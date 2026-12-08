#!/usr/bin/env bash
# Post-clone setup: env file, Python environment, dependencies, pre-commit hooks.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$REPO/.env.local"

if [[ -e "$ENV_FILE" || -L "$ENV_FILE" ]]; then
  echo "env present -> $ENV_FILE"
elif [[ -n "${WORKSPACE_CONFIG:-}" ]]; then
  ENV_DIR="$WORKSPACE_CONFIG/env/projects/$(basename "$REPO")"
  mkdir -p "$ENV_DIR"
  [[ -f "$ENV_DIR/.env.local" ]] || touch "$ENV_DIR/.env.local"
  ln -s "$ENV_DIR/.env.local" "$ENV_FILE"
  echo "linked env -> $ENV_DIR/.env.local"
else
  touch "$ENV_FILE"
  echo "created env -> $ENV_FILE"
fi

python_ok() {
  "$1" -c 'import sys; raise SystemExit(0 if (3, 12) <= sys.version_info[:2] <= (3, 13) else 1)' >/dev/null 2>&1
}

PY_BIN=""
if [[ -x "$REPO/.venv/bin/python" ]] && python_ok "$REPO/.venv/bin/python"; then
  PY_BIN="$REPO/.venv/bin/python"
else
  for candidate in python3.12 python3.13 python3; do
    if command -v "$candidate" >/dev/null 2>&1 && python_ok "$candidate"; then
      PY_BIN="$(command -v "$candidate")"
      break
    fi
  done
fi
if [[ -z "$PY_BIN" ]]; then
  echo "error: Python 3.12 or 3.13 is required (faster-whisper dependencies do not support newer Python yet)" >&2
  exit 1
fi

[[ -d "$REPO/.venv" ]] || "$PY_BIN" -m venv "$REPO/.venv"
"$REPO/.venv/bin/pip" install -q -r "$REPO/requirements.txt"
echo "venv ready -> $REPO/.venv"

if command -v pnpm >/dev/null 2>&1; then
  pnpm --dir "$REPO/web" install --frozen-lockfile
  echo "web dependencies ready -> $REPO/web/node_modules"
else
  echo "warning: pnpm not installed; web dependencies not installed" >&2
fi

if git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  if uvx --no-build pre-commit install --install-hooks >/dev/null 2>&1; then
    echo "pre-commit hooks installed"
  else
    echo "pre-commit config present; hooks not installed, custom core.hooksPath may be active"
  fi
fi
command -v uvx >/dev/null 2>&1 || echo "warning: uv not installed; make check requires it: https://docs.astral.sh/uv/"
