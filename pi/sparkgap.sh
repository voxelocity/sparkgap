#!/usr/bin/env bash
# Starts SPARKGAP on the Pi: runs the local server (unless it is already running) and opens the
# terminal full screen in Chromium. Closing the browser (Alt+F4, or SHUTDOWN TERMINAL in the menu)
# also stops the server it started.
#   --window   open in a normal window instead of full screen
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${SPARKGAP_PORT:-8073}"
URL="http://127.0.0.1:$PORT/"

up() { (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; }

server=""
if ! up; then
  python3 "$DIR/serve.py" "$PORT" >"$HOME/.sparkgap-server.log" 2>&1 &
  server=$!
  for _ in $(seq 50); do up && break; sleep 0.2; done
  up || { echo "SPARKGAP server didn't start, see ~/.sparkgap-server.log" >&2; exit 1; }
fi

browser="$(command -v chromium || command -v chromium-browser || true)"
[ -n "$browser" ] || { echo "Chromium isn't installed. Run the SPARKGAP installer again." >&2; exit 1; }

mode=(--kiosk "$URL")
[ "${1:-}" = "--window" ] && mode=(--app="$URL" --start-maximized)

# SHUTDOWN TERMINAL makes the server drop this file; when it shows up, close the browser
flag="${XDG_RUNTIME_DIR:-$HOME/.cache}/sparkgap-quit"
rm -f "$flag"

# its own browser profile, so the microphone / serial permission you give it is remembered
profile="$HOME/.config/sparkgap-browser"
"$browser" "${mode[@]}" \
  --user-data-dir="$profile" \
  --autoplay-policy=no-user-gesture-required \
  --noerrdialogs --disable-infobars --disable-session-crashed-bubble \
  --check-for-update-interval=31536000 --password-store=basic &
bpid=$!

while kill -0 "$bpid" 2>/dev/null; do
  if [ -e "$flag" ]; then
    rm -f "$flag"
    sleep 0.6 # let the halt screen show for a moment
    kill "$bpid" 2>/dev/null
    pkill -f -- "--user-data-dir=$profile" 2>/dev/null # the wrapper script may have handed off
    break
  fi
  sleep 0.5
done
wait "$bpid" 2>/dev/null

[ -n "$server" ] && kill "$server" 2>/dev/null
exit 0
