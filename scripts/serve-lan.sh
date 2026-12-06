#!/usr/bin/env bash
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-8000}"
LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || echo "<no-en0-ip>")"
set -a
[ -f "$REPO/.env.local" ] && . "$REPO/.env.local"
set +a
if ! SESSION_VOICE_TOKEN="$(security find-generic-password -s session-voice -w 2>/dev/null)"; then
  export SESSION_VOICE_TOKEN="${SESSION_VOICE_TOKEN:-$(openssl rand -hex 32)}"
  security add-generic-password -s session-voice -a "$USER" -w "$SESSION_VOICE_TOKEN" -U >/dev/null
fi
export SESSION_VOICE_TOKEN
ENCODED_TOKEN="$("$REPO/.venv/bin/python" -c 'import os, urllib.parse; print(urllib.parse.quote(os.environ["SESSION_VOICE_TOKEN"], safe=""))')"
echo "local:   http://localhost:$PORT"
echo "network: http://$LAN_IP:$PORT/#token=$ENCODED_TOKEN" # NOSONAR - LAN bootstrap is intentionally cleartext; token auth limits access
echo "         (the token is stored on each device the first time the link opens)"
echo "token:   $SESSION_VOICE_TOKEN"
cd "$REPO"
exec "$REPO/.venv/bin/uvicorn" app:app --host 0.0.0.0 --port "$PORT" --reload
