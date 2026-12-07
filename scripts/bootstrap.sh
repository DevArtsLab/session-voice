#!/usr/bin/env bash
# Post-clone setup: link workspace-store env into the repo (D14).
set -euo pipefail
WS="${WORKSPACE_CONFIG:-$(cd "$(dirname "$0")/../.." && pwd)/config}"
SLUG="session-voice"
ENV_DIR="$WS/env/projects/$SLUG"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ENV_DIR"
[[ -f "$ENV_DIR/.env.local" ]] || touch "$ENV_DIR/.env.local"
ln -sf "$ENV_DIR/.env.local" "$REPO/.env.local"
echo "linked env -> $ENV_DIR/.env.local"

# faster-whisper deps (onnxruntime) have no Python 3.14 wheels; stay on <=3.13.
PY_BIN=python3
if [[ -x "$HOME/.local/share/mise/installs/python/3.12.16/bin/python3" ]]; then
  PY_BIN="$HOME/.local/share/mise/installs/python/3.12.16/bin/python3"
elif command -v python3.12 >/dev/null 2>&1; then
  PY_BIN=python3.12
fi
[[ -d "$REPO/.venv" ]] || "$PY_BIN" -m venv "$REPO/.venv"
"$REPO/.venv/bin/pip" install -q -r "$REPO/requirements.txt"
echo "venv ready -> $REPO/.venv"

if git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  if uvx --no-build pre-commit install --install-hooks >/dev/null 2>&1; then
    echo "pre-commit hooks installed"
  else
    echo "pre-commit config present; hooks not installed, custom core.hooksPath may be active"
  fi
fi
command -v uvx >/dev/null 2>&1 || echo "warning: uv not installed; make check requires it: https://docs.astral.sh/uv/"
