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

if command -v uv >/dev/null 2>&1; then
  # NOSONAR shell:S8541: uv.lock pins hashes; --no-build fails on macOS x86 cryptography.
  (cd "$REPO" && env -u VIRTUAL_ENV -u UV_PYTHON uv sync)
  echo "venv ready -> $REPO/.venv"
else
  echo "error: uv is required for dependency sync: https://docs.astral.sh/uv/" >&2
  exit 1
fi

if command -v corepack >/dev/null 2>&1; then
  (cd "$REPO/web" && corepack pnpm install --frozen-lockfile)
  echo "web dependencies ready -> $REPO/web/node_modules"
else
  echo "warning: corepack not installed; web dependencies not installed" >&2
fi

if git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  if uvx --no-build pre-commit install --install-hooks >/dev/null 2>&1; then
    echo "pre-commit hooks installed"
  else
    echo "pre-commit config present; hooks not installed, custom core.hooksPath may be active"
  fi
fi
command -v uvx >/dev/null 2>&1 || echo "warning: uv not installed; make check requires it: https://docs.astral.sh/uv/"
