#!/usr/bin/env bash
# Removes SPARKGAP's menu entry, desktop icon, start-at-boot entry and browser profile,
# then offers to delete the SPARKGAP folder itself.
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
desk="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
rm -f "$HOME/.local/share/applications/sparkgap.desktop" "$desk/sparkgap.desktop" "$HOME/.config/autostart/sparkgap.desktop"
rm -rf "$HOME/.config/sparkgap-browser"
rm -f "$HOME/.sparkgap-server.log"
echo "Removed the SPARKGAP menu entry, desktop icon, start-at-boot entry and browser profile."
a=""
[ -r /dev/tty ] && read -r -p "Also delete $DIR (the program itself)? [y/N] " a < /dev/tty
case "$a" in
  [yY]*) rm -rf "$DIR" && echo "Deleted $DIR." ;;
  *) echo "Kept $DIR." ;;
esac
echo "Your morsechat log-in (if any) is in ~/.sparkgap; delete that folder too if you want it gone."
