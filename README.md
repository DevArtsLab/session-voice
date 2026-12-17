# session-voice

Voice front-end for Devin, session reader, and live transcription:

- Talk to a real Devin coding session hands-free.
- Discuss long text sessions instead of reading them.
- Transcribe meeting or call audio.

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

- Backend: FastAPI + uvicorn. `app.py` bootstraps and wires routers: `voice`, `devin_api`, `outbox`, `llm`, `transcribe`, `telegram_api`, `files_api`; shared state in `store`, `devin_runtime`, `auth`, `models`.
- Backend ownership: state, credentials, Devin ACP bridges, outbox delivery, notes, transcripts.
- Devin bridge: `devin_bridge.py` wraps `devin acp` as newline-delimited JSON-RPC over stdio.
- Frontend: vinext app in `web/`; only browser UI.
- Local app: http://localhost:4180.
- API: http://localhost:8000.
- Talk to Devin: uses Devin itself as the brain.
- Browser voice paths: browser SpeechRecognition and SpeechSynthesis.
- ElevenLabs paths: use `ELEVENLABS_API_KEY` from `.env.local`; stop when quota is exhausted.
- Runtime output: gitignored `data/`, `notes/`, `transcripts/`.

## Architecture

Pipeline detail lives in `docs/architecture.md`. The animated diagrams below are generated from `scripts/gen-arch-diagrams.py` (`make diagrams`); all eight render in dark or light mode and animate in place.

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
| `OUTBOX_TARGET_CWD`                   | Fallback repository path for queued instructions.                                                                                    |
| `OUTBOX_POLL_SECONDS`                 | Approved-instruction polling interval; default `3`.                                                                                  |
| `WHISPER_MODEL`                       | Local faster-whisper model; default `base`.                                                                                          |

Repository picker behavior: lists git repositories directly under `SESSION_VOICE_REPOS_ROOT`, plus this checkout. Names are sorted alphabetically. Queued instructions resolve their `session` field as a repository directory name under the same root, or as a live bridge with that directory name.

## Run

Manual development:

```sh
.venv/bin/uvicorn app:app --port 8000
pnpm --dir web dev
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

## LAN access

- `scripts/serve-lan.sh`: binds `0.0.0.0`.
- Token: uses `SESSION_VOICE_TOKEN` from `.env.local` when set.
- Token storage: macOS Keychain when available, otherwise gitignored `data/lan-token`.
- Output: prints local and LAN URLs plus the token.
- API auth: every `/api/*` route requires `Authorization: Bearer <token>`.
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
- Standard local install backend: `127.0.0.1:8000`.
- Transcription cloud: not used for local Whisper audio.

## API

| Endpoint                         | Purpose                                                                                                                                                                                                                                            |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/agent`                 | Ensure the ElevenLabs convai agent exists; return `agentId`.                                                                                                                                                                                       |
| `GET/POST/DELETE /api/sessions`  | Session library CRUD.                                                                                                                                                                                                                              |
| `GET /api/scribe-token`          | Mint a single-use realtime Scribe token.                                                                                                                                                                                                           |
| `GET /api/transcribe/providers`  | Report transcription provider availability.                                                                                                                                                                                                        |
| `POST /api/transcribe`           | Transcribe multipart audio with local faster-whisper.                                                                                                                                                                                              |
| `GET /api/llm/providers`         | List OpenRouter and Ollama reader models.                                                                                                                                                                                                          |
| `POST /api/llm/chat`             | Reader chat completion; optional `provider` and `model`. `tools:true` + `cwd` enables a read-only tool loop (list_files, read_file, search_files, outbox_status under the workspace root; send_instruction queues to the outbox); OpenRouter only. |
| `GET /api/quota`                 | ElevenLabs credit usage, remaining credits, reset time.                                                                                                                                                                                            |
| `POST /api/notes`                | Write markdown to `notes/`.                                                                                                                                                                                                                        |
| `POST /api/instructions`         | Queue an instruction for a Devin session.                                                                                                                                                                                                          |
| `GET /api/outbox`                | List queued, approved, processing, sent, and failed instructions.                                                                                                                                                                                  |
| `POST /api/outbox/{id}/approve`  | Approve one queued instruction for worker dispatch.                                                                                                                                                                                                |
| `POST /api/outbox/{id}/send`     | Manually dispatch or retry one instruction.                                                                                                                                                                                                        |
| `POST /api/transcripts`          | Save transcript markdown to `transcripts/`.                                                                                                                                                                                                        |
| `GET /api/devin/workdirs`        | List selectable git repositories and saved Devin session ids.                                                                                                                                                                                      |
| `POST /api/devin/session`        | Start or resume a Devin ACP bridge for a repo path.                                                                                                                                                                                                |
| `POST /api/devin/session/load`   | Load an existing Devin session by id into a bridge.                                                                                                                                                                                                |
| `POST /api/devin/session/new`    | Start a fresh Devin session on a repo path.                                                                                                                                                                                                        |
| `GET /api/devin/sessions`        | List Devin sessions from the Devin CLI store, optionally filtered by cwd.                                                                                                                                                                          |
| `POST /api/devin/chat`           | Send one text turn to a Devin session; return reply and activity.                                                                                                                                                                                  |
| `POST /api/devin/cancel`         | Cancel an in-flight Devin turn.                                                                                                                                                                                                                    |
| `GET /api/devin/status`          | List live bridges: cwd, session id, alive state.                                                                                                                                                                                                   |
| `POST /api/telegram/webhook`     | Telegram bot webhook; separate secret-gated channel.                                                                                                                                                                                               |
| `POST /api/telegram/set-webhook` | Register the Telegram webhook.                                                                                                                                                                                                                     |

## Reference

- Architecture and pipeline detail: `docs/architecture.md`.
- Agent-facing operational notes: `AGENTS.md`.
