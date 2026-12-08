#!/bin/sh
# Manage the three session-voice launchd services (api, web, tunnel).
# Usage: scripts/launchd.sh install | restart | stop | status | uninstall
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
LABEL_BASE=com.devartslab.session-voice
AGENTS_DIR="$HOME/Library/LaunchAgents"
LOG_DIR="$HOME/Library/Logs/session-voice"
NODE_BIN="$HOME/.local/share/mise/installs/node/lts/bin"
SVC_PATH="$HOME/.local/bin:$NODE_BIN:/usr/local/bin:/usr/bin:/bin"

plist_write() { # name program-args...
  name=$1; shift
  args=""
  for a in "$@"; do
    args="$args    <string>$(printf '%s' "$a" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g')</string>
"
  done
  cat > "$AGENTS_DIR/$LABEL_BASE-$name.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL_BASE-$name</string>
  <key>ProgramArguments</key>
  <array>
$args  </array>
  <key>WorkingDirectory</key>
  <string>$ROOT</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$SVC_PATH</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/$name.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/$name.log</string>
</dict>
</plist>
EOF
}

render() {
  mkdir -p "$AGENTS_DIR" "$LOG_DIR"
  plist_write api "$ROOT/.venv/bin/uvicorn" app:app --host 127.0.0.1 --port 8000
  plist_write web /bin/sh -c "cd '$ROOT/web' && pnpm build && exec pnpm exec vite preview --host 127.0.0.1 --port 4180 --strictPort"
  plist_write tunnel /usr/local/bin/cloudflared tunnel --config "$HOME/.cloudflared/session-voice.yml" run
}

boot() { # load-or-reload one service
  launchctl bootout "gui/$(id -u)/$LABEL_BASE-$1" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$AGENTS_DIR/$LABEL_BASE-$1.plist"
}

case "${1:-}" in
  install)
    render
    for s in api web tunnel; do boot "$s"; done
    echo "installed: $LABEL_BASE-{api,web,tunnel}"
    ;;
  restart)
    for s in api web tunnel; do launchctl kickstart -k "gui/$(id -u)/$LABEL_BASE-$s"; done
    echo "restarted"
    ;;
  status)
    for s in api web tunnel; do
      printf '%-8s ' "$s"
      launchctl print "gui/$(id -u)/$LABEL_BASE-$s" 2>/dev/null | sed -n 's/^ *state = //p' | head -1 || echo "not loaded"
    done
    ;;
  stop)
    for s in api web tunnel; do launchctl bootout "gui/$(id -u)/$LABEL_BASE-$s" 2>/dev/null || true; done
    echo "stopped"
    ;;
  uninstall)
    for s in api web tunnel; do
      launchctl bootout "gui/$(id -u)/$LABEL_BASE-$s" 2>/dev/null || true
      rm -f "$AGENTS_DIR/$LABEL_BASE-$s.plist"
    done
    echo "uninstalled"
    ;;
  *)
    echo "usage: $0 install | restart | stop | status | uninstall" >&2
    exit 2
    ;;
esac
