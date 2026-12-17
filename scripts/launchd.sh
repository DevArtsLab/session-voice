#!/bin/sh
# Manage optional macOS launchd services for the api, web, and tunnel processes.
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)

if [ "$(uname -s)" != "Darwin" ]; then
  echo "launchd services are only available on macOS" >&2
  exit 1
fi

if [ -f "$ROOT/.env.local" ]; then
  set -a
  . "$ROOT/.env.local"
  set +a
fi

AGENTS_DIR="$HOME/Library/LaunchAgents"
if [ -z "${SESSION_VOICE_LABEL_BASE:-}" ] && [ -f "$AGENTS_DIR/com.devartslab.session-voice-api.plist" ]; then
  LABEL_BASE=com.devartslab.session-voice
else
  LABEL_BASE=${SESSION_VOICE_LABEL_BASE:-local.session-voice}
fi
API_PORT=${SESSION_VOICE_API_PORT:-8000}
WEB_PORT=${SESSION_VOICE_WEB_PORT:-4180}
API_ORIGIN=${SESSION_VOICE_API_ORIGIN:-http://127.0.0.1:$API_PORT}
LOG_DIR=${SESSION_VOICE_LOG_DIR:-"$HOME/Library/Logs/session-voice"}

COREPACK_BIN=$(command -v corepack 2>/dev/null || true)
if [ -z "$COREPACK_BIN" ]; then
  echo "error: corepack is required" >&2
  exit 1
fi
PNPM_DIR=$(dirname "$COREPACK_BIN")
SVC_PATH="$PNPM_DIR:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

TUNNEL_CONFIG=${SESSION_VOICE_TUNNEL_CONFIG:-"$HOME/.cloudflared/session-voice.yml"}
TUNNEL_WANTED=0
if [ -n "${SESSION_VOICE_TUNNEL_CONFIG:-}" ] || [ -f "$TUNNEL_CONFIG" ]; then
  TUNNEL_WANTED=1
fi

CLOUDFLARED_BIN=${CLOUDFLARED_BIN:-}
if [ -z "$CLOUDFLARED_BIN" ]; then
  if command -v cloudflared >/dev/null 2>&1; then
    CLOUDFLARED_BIN=$(command -v cloudflared)
  elif [ -x /opt/homebrew/bin/cloudflared ]; then
    CLOUDFLARED_BIN=/opt/homebrew/bin/cloudflared
  elif [ -x /usr/local/bin/cloudflared ]; then
    CLOUDFLARED_BIN=/usr/local/bin/cloudflared
  fi
fi
if [ "$TUNNEL_WANTED" -eq 1 ] && [ -z "$CLOUDFLARED_BIN" ]; then
  echo "error: cloudflared is required for the configured tunnel" >&2
  exit 1
fi

plist_write() { # name workdir program-args...
  name=$1; workdir=$2; shift 2
  args=""
  for a in "$@"; do
    escaped=$(printf '%s' "$a" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g')
    args="$args    <string>$escaped</string>"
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
  <string>$workdir</string>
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

build_web() {
  (cd "$ROOT/web" && SESSION_VOICE_API_ORIGIN="$API_ORIGIN" "$COREPACK_BIN" pnpm build)
}

render() {
  mkdir -p "$AGENTS_DIR" "$LOG_DIR"
  plist_write api "$ROOT" "$ROOT/.venv/bin/uvicorn" app:app --host 127.0.0.1 --port "$API_PORT"
  plist_write web "$ROOT/web" "$ROOT/web/node_modules/.bin/vite" preview --host 127.0.0.1 --port "$WEB_PORT" --strictPort
  if [ "$TUNNEL_WANTED" -eq 1 ]; then
    plist_write tunnel "$ROOT" "$CLOUDFLARED_BIN" tunnel --config "$TUNNEL_CONFIG" run
  fi
}

boot() { # load-or-reload one service
  launchctl bootout "gui/$(id -u)/$LABEL_BASE-$1" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$AGENTS_DIR/$LABEL_BASE-$1.plist"
}

case "${1:-}" in
  install)
    build_web
    render
    for s in api web; do boot "$s"; done
    if [ "$TUNNEL_WANTED" -eq 1 ]; then boot tunnel; fi
    echo "installed: $LABEL_BASE-api, $LABEL_BASE-web$( [ "$TUNNEL_WANTED" -eq 1 ] && printf ', %s' "$LABEL_BASE-tunnel" )"
    ;;
  restart)
    build_web
    for s in api web tunnel; do
      if [ -f "$AGENTS_DIR/$LABEL_BASE-$s.plist" ]; then
        launchctl kickstart -k "gui/$(id -u)/$LABEL_BASE-$s"
      fi
    done
    echo "restarted"
    ;;
  status)
    for s in api web tunnel; do
      state=$(launchctl print "gui/$(id -u)/$LABEL_BASE-$s" 2>/dev/null | sed -n 's/^[[:space:]]*state = //p' | head -1 || true)
      printf '%-8s %s\n' "$s" "${state:-not loaded}"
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
