#!/usr/bin/env bash
# Post-clone setup: link workspace-store env into the repo (D14).
set -euo pipefail
WS="${WORKSPACE_CONFIG:-$(cd "$(dirname "$0")/../.." && pwd)/config}"
SLUG="session-voice"
ENV_DIR="$WS/env/projects/$SLUG"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ENV_DIR"
[ -f "$ENV_DIR/.env.local" ] || touch "$ENV_DIR/.env.local"
ln -sf "$ENV_DIR/.env.local" "$REPO/.env.local"
echo "linked env -> $ENV_DIR/.env.local"

[ -d "$REPO/.venv" ] || python3 -m venv "$REPO/.venv"
"$REPO/.venv/bin/pip" install -q -r "$REPO/requirements.txt"
echo "venv ready -> $REPO/.venv"
