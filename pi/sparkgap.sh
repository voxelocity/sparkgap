#!/usr/bin/env bash
# Starts SPARKGAP on the Pi: runs the local server (unless it is already running) and opens the
# terminal full screen in Chromium. Closing the browser (Alt+F4) also stops the server it started.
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

# its own browser profile, so the microphone / serial permission you give it is remembered
"$browser" "${mode[@]}" \
  --user-data-dir="$HOME/.config/sparkgap-browser" \
  --autoplay-policy=no-user-gesture-required \
  --noerrdialogs --disable-infobars --disable-session-crashed-bubble \
  --check-for-update-interval=31536000 --password-store=basic

[ -n "$server" ] && kill "$server" 2>/dev/null
exit 0
