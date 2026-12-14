#!/usr/bin/env bash
# SPARKGAP installer for Raspberry Pi OS (works on other Debian / Ubuntu desktops too).
#
#   curl -fsSL https://raw.githubusercontent.com/voxelocity/sparkgap/main/install.sh | bash
#
# Installs what it needs (Python 3, git, Chromium), puts SPARKGAP in ~/sparkgap, and adds it to
# the applications menu and the desktop. It can also start SPARKGAP full screen at boot.
# Run the same command again to update.
set -euo pipefail

REPO="${SPARKGAP_REPO:-https://github.com/voxelocity/sparkgap.git}"
DIR="${SPARKGAP_DIR:-$HOME/sparkgap}"

say()  { printf '\033[1;36m>> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!! %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m!! %s\033[0m\n' "$*" >&2; exit 1; }
# questions read the keyboard even though the script itself arrives through a pipe
ask() { local a=""; if [ -r /dev/tty ]; then read -r -p "$1 " a < /dev/tty || true; fi; printf '%s' "$a"; }

[ "$(uname -s)" = Linux ] || die "This installer is for Raspberry Pi OS / Linux. On Windows, use start-windows.cmd."
[ "$(id -u)" -ne 0 ] || die "Run it as your normal user, not with sudo. It asks for your password itself when it needs to."
command -v apt-get >/dev/null || die "This needs a Debian-based system (Raspberry Pi OS, Debian or Ubuntu)."

say "SPARKGAP installer"

# ---- packages ----
need=()
command -v python3 >/dev/null || need+=(python3)
command -v git >/dev/null || need+=(git)
browser=""
for b in chromium chromium-browser; do
  if command -v "$b" >/dev/null; then browser="$b"; break; fi
done
if [ ${#need[@]} -gt 0 ] || [ -z "$browser" ]; then
  say "Installing packages (this can take a few minutes)"
  sudo apt-get update
  if [ -z "$browser" ]; then
    # Raspberry Pi OS Bookworm and newer call it chromium, older releases chromium-browser
    if apt-cache show chromium >/dev/null 2>&1; then need+=(chromium); else need+=(chromium-browser); fi
  fi
  sudo apt-get install -y "${need[@]}"
else
  say "Python, git and Chromium are already installed"
fi

# ---- the code ----
if [ -d "$DIR/.git" ]; then
  say "Updating $DIR"
  git -C "$DIR" pull --ff-only || die "Could not update $DIR (were files in it changed?). Move it away and run this again."
elif [ -e "$DIR" ]; then
  die "$DIR already exists but isn't a SPARKGAP download. Move it away, then run this again."
else
  say "Downloading SPARKGAP into $DIR"
  git clone --depth 1 "$REPO" "$DIR"
fi
chmod +x "$DIR/pi/sparkgap.sh" "$DIR/pi/uninstall.sh" "$DIR/install.sh"

# ---- menu entry and desktop icon ----
entry() {
  cat <<EOF
[Desktop Entry]
Type=Application
Name=SPARKGAP
Comment=Morse code terminal
Exec=/bin/bash "$DIR/pi/sparkgap.sh"
Icon=$DIR/pi/sparkgap.svg
Terminal=false
Categories=Network;HamRadio;
EOF
}
apps="$HOME/.local/share/applications"
mkdir -p "$apps"
entry > "$apps/sparkgap.desktop"
say "Added SPARKGAP to the applications menu"
desk="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
if [ -d "$desk" ]; then
  entry > "$desk/sparkgap.desktop"
  chmod +x "$desk/sparkgap.desktop"
  command -v gio >/dev/null && gio set "$desk/sparkgap.desktop" metadata::trusted true 2>/dev/null || true
  say "Added a SPARKGAP icon to the desktop"
fi

# ---- start at boot? ----
auto="$HOME/.config/autostart/sparkgap.desktop"
if [ -n "${SPARKGAP_AUTOSTART:-}" ]; then
  a="$SPARKGAP_AUTOSTART"
elif [ -e "$auto" ]; then
  a="$(ask 'Keep starting SPARKGAP full screen when the Pi boots? [Y/n]')"; [ -z "$a" ] && a=y
else
  a="$(ask 'Start SPARKGAP full screen every time the Pi boots? [y/N]')"
fi
case "$a" in
  [yY]*) mkdir -p "$(dirname "$auto")"; entry > "$auto"; say "SPARKGAP will start at boot" ;;
  *) rm -f "$auto" ;;
esac

# ---- serial port (USB PTT / key cable) ----
if getent group dialout >/dev/null && ! id -nG | grep -qw dialout; then
  sudo usermod -aG dialout "$USER" && warn "Added you to the dialout group for USB radio cables. Log out and back in once for it to work."
fi

cat <<EOF

$(printf '\033[1;32m')SPARKGAP is installed.$(printf '\033[0m')

  Start it:      the SPARKGAP icon (desktop or menu), or  ~/sparkgap/pi/sparkgap.sh
  In a window:   ~/sparkgap/pi/sparkgap.sh --window
  Leave it:      Alt+F4
  Update:        run the same install command again
  Remove it:     ~/sparkgap/pi/uninstall.sh

The first time you use a real radio or the microphone, Chromium asks for permission once.
EOF
