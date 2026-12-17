#!/usr/bin/env bash
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-8000}"

if command -v ipconfig >/dev/null 2>&1; then
  LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || true)"
fi
if [[ -z "${LAN_IP:-}" ]] && command -v hostname >/dev/null 2>&1; then
  LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
fi
LAN_IP="${LAN_IP:-<no-lan-ip>}"

set -a
[[ -f "$REPO/.env.local" ]] && . "$REPO/.env.local"
set +a

if [[ -z "${SESSION_VOICE_TOKEN:-}" ]]; then
  if command -v security >/dev/null 2>&1; then
    if ! SESSION_VOICE_TOKEN="$(security find-generic-password -s session-voice -a SESSION_VOICE_TOKEN -w 2>/dev/null)"; then
      if [[ -z "${USER:-}" ]] || ! SESSION_VOICE_TOKEN="$(security find-generic-password -s session-voice -a "$USER" -w 2>/dev/null)"; then
        SESSION_VOICE_TOKEN="$(openssl rand -hex 32)"
      fi
      security add-generic-password -s session-voice -a SESSION_VOICE_TOKEN -w "$SESSION_VOICE_TOKEN" -U >/dev/null
    fi
  else
    TOKEN_FILE="$REPO/data/lan-token"
    mkdir -p "$REPO/data"
    if [[ -f "$TOKEN_FILE" ]]; then
      SESSION_VOICE_TOKEN="$(cat "$TOKEN_FILE")"
    else
      SESSION_VOICE_TOKEN="$(openssl rand -hex 32)"
      (umask 077 && printf '%s' "$SESSION_VOICE_TOKEN" > "$TOKEN_FILE")
    fi
  fi
fi
export SESSION_VOICE_TOKEN
export AUTH_MODE=token

ENCODED_TOKEN="$("$REPO/.venv/bin/python" -c 'import os, urllib.parse; print(urllib.parse.quote(os.environ["SESSION_VOICE_TOKEN"], safe=""))')"
echo "local:   http://localhost:$PORT"
echo "network: http://$LAN_IP:$PORT/#token=$ENCODED_TOKEN" # NOSONAR - LAN bootstrap is intentionally cleartext; token auth limits access
echo "         (the token is stored on each device the first time the link opens)"
echo "token:   $SESSION_VOICE_TOKEN"
cd "$REPO"
exec "$REPO/.venv/bin/uvicorn" app:app --host 0.0.0.0 --port "$PORT" --reload
