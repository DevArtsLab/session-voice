#!/usr/bin/env bash
# Serve the app on localhost and the LAN IP (other devices on the network).
# Note: voice features need a secure context - mic works on localhost, other
# devices can type unless served over HTTPS.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-8000}"
LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || echo "<no-en0-ip>")"
echo "local:   http://localhost:$PORT"
echo "network: http://$LAN_IP:$PORT"
cd "$REPO"
exec "$REPO/.venv/bin/uvicorn" app:app --host 0.0.0.0 --port "$PORT" --reload
