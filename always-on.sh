#!/usr/bin/env bash
# Keep Swara Lens running in the background on this Mac, at http://swaralens.xyz
#   ./always-on.sh          start it now and at every login
#   ./always-on.sh remove   stop it and stop starting it at login
#
# The app listens on port 80, so the address needs no port number, and answers
# only this computer. The name itself is one line in /etc/hosts, which needs your
# password once; this script prints that line rather than running sudo for you.
set -euo pipefail
cd "$(dirname "$0")"
HERE="$(pwd)"
LABEL="xyz.swaralens.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/swara-lens.log"
DOMAIN="gui/$(id -u)"

if [ "${1:-}" = "remove" ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Swara Lens no longer runs in the background."
  echo "The swaralens.xyz line in /etc/hosts can stay or go; it points only at this Mac."
  exit 0
fi

# set up the Python environment and the demo the first time, as ./run.sh does
if [ ! -x .venv/bin/python ] || [ ! -f .venv/.installed ]; then
  echo "Run ./run.sh once first, so the app can set itself up." >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$HERE/.venv/bin/python</string>
    <string>-m</string><string>swaralens</string>
    <string>serve</string><string>--port</string><string>80</string><string>--no-open</string>
  </array>
  <key>WorkingDirectory</key><string>$HERE</string>
  <key>EnvironmentVariables</key>
  <dict><key>PYTHONUNBUFFERED</key><string>1</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"

for _ in $(seq 1 30); do
  curl -s -o /dev/null http://localhost/api/songs && break
  sleep 0.5
done
if ! curl -s -o /dev/null http://localhost/api/songs; then
  echo "It did not start; see $LOG" >&2
  exit 1
fi
echo "Swara Lens is running at http://localhost and will start at every login."

if ! grep -qE '^[[:space:]]*127\.0\.0\.1[[:space:]].*\bswaralens\.xyz\b' /etc/hosts; then
  echo
  echo "To open it as http://swaralens.xyz, add the name to /etc/hosts (asks for your password once):"
  echo
  echo "  printf '\\n127.0.0.1 swaralens.xyz www.swaralens.xyz\\n' | sudo tee -a /etc/hosts >/dev/null && sudo killall -HUP mDNSResponder"
fi
