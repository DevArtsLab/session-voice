# session-voice

Voice front-end for Devin, session reader, and live transcription:

- Talk to a real Devin coding session hands-free.
- Discuss long text sessions instead of reading them.
- Transcribe meeting or call audio.

## Contents

- [Screenshots](#screenshots)
- [Stack](#stack)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Setup](#setup)
- [Run](#run)
- [LAN access](#lan-access)
- [Pages](#pages)
- [Reference](#reference)

## Screenshots

**Talk to Devin**

<img src="docs/screenshots/talk-to-devin.png">

**Live transcript**

<img src="docs/screenshots/transcribe.png">

**Telegram bot**

<img src="docs/screenshots/telegram.jpg" width="320">

**Diagram command panel**

<img src="docs/screenshots/diagram-panel.png">

## Stack

- Backend: FastAPI + uvicorn. `app.py` is the composition root; domain routers live in `voice/`, `devin/`, `outbox/`, `llm/`, `transcribe/`, `telegram/`, `files/`, and `tts/`; shared state, auth, prompts, and schemas live in `core/`.
- Backend ownership: state, credentials, Devin ACP bridges, outbox delivery, notes, transcripts.
- Devin bridge: `devin/bridge.py` wraps `devin acp` as newline-delimited JSON-RPC over stdio.
- Frontend: vinext app in `web/`; only browser UI.
- Talk to Devin: uses Devin itself as the brain.
- Browser voice paths: browser SpeechRecognition and SpeechSynthesis.
- ElevenLabs paths: use `ELEVENLABS_API_KEY` from `.env.local`; stop when quota is exhausted.
- Runtime output: gitignored `data/`, `notes/`, `transcripts/`.

## Architecture

- Pipeline detail lives in `docs/architecture.md`.
- The animated diagrams below are generated from `scripts/gen-arch-diagrams.py` (`make diagrams`); all eight render in dark or light mode and animate in place.

**Topology**

<img src="docs/diagrams/topology.svg">

**Talk to Devin**

<img src="docs/diagrams/talk-to-devin.svg">

**Discuss via ElevenLabs**

<img src="docs/diagrams/discuss-elevenlabs.svg">

**Discuss via browser voice**

<img src="docs/diagrams/browser-voice.svg">

**Transcribe paths**

<img src="docs/diagrams/transcribe.svg">

**Outbox lifecycle**

<img src="docs/diagrams/outbox.svg">

**State ownership**

<img src="docs/diagrams/state-ownership.svg">

**Access boundary**

<img src="docs/diagrams/access-boundary.svg">

## Requirements

- Python 3.12 or 3.13.
- Node.js and pnpm for the frontend.
- Devin CLI for Talk to Devin and queued-instruction delivery.
- Optional: ElevenLabs, OpenRouter, Ollama, faster-whisper, Cloudflare Tunnel, Telegram.

## Setup

```sh
scripts/bootstrap.sh
```

- Creates `.env.local` in the checkout when it does not exist.
- Optional external env store: set `WORKSPACE_CONFIG` before running bootstrap to link `.env.local` into `$WORKSPACE_CONFIG/env/projects/<checkout-name>/`.
- Creates `.venv`, installs Python dependencies, installs web dependencies, and installs Ruff pre-commit hooks when the local git hook path allows it.
- Add keys to `.env.local`; never commit it.

Optional Piper TTS is not installed by default because the `piper-tts` Python package declares GPL-3.0-or-later.
To opt in locally, install a Piper binary so `piper` is on `PATH`, or run `uv pip install piper-tts` inside `.venv`, then set `PIPER_MODEL` to a local `.onnx` voice.
The app uses browser speech when Piper is unavailable.

ElevenLabs setup:

```sh
npx -y @elevenlabs/cli@latest onboard connect --env-path .env.local
```

Common environment variables (full inventory: `.env.example`):

| Variable                              | Purpose                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `ELEVENLABS_API_KEY`                  | ElevenLabs voice and Scribe transcription.                                                                                           |
| `LLM_API_KEY` or `OPENROUTER_API_KEY` | OpenRouter reader models.                                                                                                            |
| `LLM_MODELS`                          | Comma-separated OpenRouter model list.                                                                                               |
| `OLLAMA_BASE_URL`                     | Ollama URL; default `http://localhost:11434/v1`.                                                                                     |
| `SESSION_VOICE_TOKEN`                 | API bearer token; required when `AUTH_MODE=token`.                                                                                   |
| `AUTH_MODE`                           | `access` (Access JWT via tunnel), `token` (bearer), or `local` (loopback only); auto-detected when unset, missing config hard-fails. |
| `SESSION_VOICE_ALLOWED_HOSTS`         | Comma-separated extra hostnames accepted in `access`/`local` mode, for custom tunnel or frontend hostnames.                          |
| `SESSION_VOICE_REPOS_ROOT`            | Directory scanned for sibling git repositories; default is the checkout's parent directory.                                          |
| `OUTBOX_TARGET_CWD`                   | Fallback repository path only for queued instructions with no named repository.                                                      |
| `OUTBOX_POLL_SECONDS`                 | Approved-instruction polling interval; default `3`.                                                                                  |
| `DEVIN_PERMISSION_MODE`               | Initial Devin tool-permission mode before the saved Telegram mode is read; default `ask`.                                             |
| `DEVIN_MAX_BRIDGES`                   | Maximum live Devin agent subprocesses; default `8`.                                                                                  |
| `WHISPER_MODEL`                       | Local faster-whisper model; default `base`.                                                                                          |
| `TRANSCRIBE_MAX_UPLOAD_BYTES`         | Local transcription upload cap; default 25 MB.                                                                                       |
| `TRANSCRIBE_MAX_AUDIO_SECONDS`        | Local transcription duration cap; default `600`.                                                                                     |
| `PIPER_MODEL`                         | Optional local Piper `.onnx` voice path.                                                                                             |
| `TTS_PIPER`                           | Set `0` to disable server-side Piper TTS.                                                                                            |

Folder picker behavior:

- Lists this checkout, git checkouts under `SESSION_VOICE_REPOS_ROOT`, saved session folders, and folders added with Choose folder.
- Choose folder browses directories on the backend host and remembers picks in `data/devin-workdirs.json`.
- Remembered picks form the explicit allowlist for agent folders outside the repository root.
- Names are sorted alphabetically.
- Queued instructions resolve their `session` field as a repository directory name under the same root, or as a live bridge with that directory name.

## Run

Manual development:

```sh
.venv/bin/uvicorn app:app --port 8000
cd web && corepack pnpm dev
```

Optional macOS launchd services:

```sh
scripts/launchd.sh install
scripts/launchd.sh restart
scripts/launchd.sh stop
scripts/launchd.sh status
```

- `install`: writes and loads api and web services; api listens on `SESSION_VOICE_API_PORT` (default `8000`), web on `SESSION_VOICE_WEB_PORT` (default `4180`).
- Labels default to `local.session-voice-api` and `local.session-voice-web`; override with `SESSION_VOICE_LABEL_BASE`.
- Tunnel service is optional. It is included when `SESSION_VOICE_TUNNEL_CONFIG` points to a cloudflared config or when the default `$HOME/.cloudflared/session-voice.yml` exists.
- Logs default to `$HOME/Library/Logs/session-voice`; override with `SESSION_VOICE_LOG_DIR`.
- `restart`: rebuilds the frontend before restarting services.
- `stop`: unloads services without uninstalling; `uninstall` removes the generated plists.

Disable auto-start at login without uninstalling, substituting the configured label base:

```sh
launchctl disable gui/$(id -u)/local.session-voice-api
launchctl disable gui/$(id -u)/local.session-voice-web
launchctl disable gui/$(id -u)/local.session-voice-tunnel
```

- Re-enable: same commands with `enable` instead of `disable`, then `scripts/launchd.sh install`.
- Local UI: http://localhost:4180.
- `:8000`: API-only.

Reset to a fresh checkout:

```sh
scripts/launchd.sh stop
git clean -fdx -e data/ -e notes/ -e transcripts/ -e .env.local -e .impeccable/
scripts/bootstrap.sh
scripts/launchd.sh install
```

- Stop first: running services hold files open inside `.venv/` and `web/node_modules/`, so a clean under live processes leaves invalid directory husks that break `uv sync`.
- `stop` unloads services, so bring-up is `install`; `restart` only works on loaded services.
- `-e` flags preserve runtime state and local config; drop `-e .impeccable/` only when the design screenshots are disposable.
- `bootstrap.sh` clears `VIRTUAL_ENV`/`UV_PYTHON` before `uv sync`, so a stale shell activation cannot steer interpreter selection; `requires-python` bounds the result to 3.12 or 3.13.

Detailed refresh procedure:

```bash
scripts/launchd.sh stop
mise deactivate
git clean -fdx -e data/ -e notes/ -e transcripts/ -e .env.local -e .impeccable/
rm -rf .venv web/node_modules
uv sync
eval "$(mise activate zsh)"
(cd web && corepack pnpm install)
scripts/launchd.sh install
curl -s --retry 5 --retry-connrefused --retry-delay 1 localhost:8000/api/sessions
make check
```

## LAN access

- `scripts/serve-lan.sh`: binds `0.0.0.0`.
- Token: uses `SESSION_VOICE_TOKEN` from `.env.local` when set.
- Token storage: macOS Keychain when available, otherwise gitignored `data/lan-token`.
- Output: prints local and LAN URLs plus the token.
- API auth: every backend route requires `Authorization: Bearer <token>`.
- Browser access: open the printed `?token=` URL once per device or enter the token when prompted.
- Mic and voice: require a secure context; other devices get typed input unless the app is served over HTTPS.

## Pages

| Path          | Purpose                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`           | Talk to Devin in a selected repo; save long text sessions and discuss them through the selected reader engine; review and approve queued instructions; save conversation transcripts. |
| `/transcribe` | Realtime speech-to-text from mic or shared tab/system audio through ElevenLabs Scribe, browser speech recognition, or local faster-whisper; save transcripts.                         |

- Reader-engine scope: engine and model selects on `/` affect only session-reader Discuss buttons.
- OpenRouter: cloud provider.
- Ollama: local provider.
- Local Whisper scope: audio chunks upload from the browser to this app's FastAPI backend for transcription.
- Transcription cloud: not used for local Whisper audio.

## Reference

- Architecture and pipeline detail: `docs/architecture.md`.
- Runtime API contract: generated from `core/models.py` and the domain routers; this README does not mirror it.
- Agent-facing operational notes: `AGENTS.md`.
- [Listen to the podcast](https://notebooklm.link.google/geG2v3XtAAgC).
