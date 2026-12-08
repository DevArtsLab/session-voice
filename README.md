# session-voice

Voice front-end for Devin, session reader, and live transcription:

- Talk to a real Devin coding session hands-free.
- Discuss long text sessions instead of reading them.
- Transcribe meeting or call audio.

## Stack

- Backend: FastAPI + uvicorn in `app.py`.
- Backend ownership: state, credentials, Devin ACP bridges, outbox delivery, notes, transcripts.
- Devin bridge: `devin_bridge.py` wraps `devin acp` as newline-delimited JSON-RPC over stdio.
- Frontend: vinext app in `web/`; only browser UI.
- Local app: http://localhost:4180.
- API: http://localhost:8000.
- Talk to Devin: uses Devin itself as the brain.
- Browser voice paths: browser SpeechRecognition and SpeechSynthesis.
- ElevenLabs paths: use `ELEVENLABS_API_KEY` from `.env.local`; stop when quota is exhausted.
- Runtime output: gitignored `data/`, `notes/`, `transcripts/`.

## Reference

- Architecture and pipeline detail: `docs/architecture.md`.
- Agent-facing operational notes: `AGENTS.md`.

## Setup

```sh
scripts/bootstrap.sh
```

- `bootstrap.sh`: links `.env.local` to the workspace config store, creates `.venv` with dependencies, installs Ruff pre-commit hooks when the local git hook path allows it.
- Fresh checkout key location: `config/env/projects/session-voice/.env.local`.
- Alternative: run this through the symlink:

```sh
npx -y @elevenlabs/cli@latest onboard connect --env-path .env.local
```

## Run

```sh
scripts/launchd.sh install
scripts/launchd.sh restart
scripts/launchd.sh stop
scripts/launchd.sh status
```

- `install`: writes and loads three LaunchAgents: api on `:8000`, web on `:4180`, Cloudflare tunnel.
- macOS: starts the services at login and keeps them alive.
- `restart`: rebuilds `web/` and restarts all three services.
- `stop`: unloads all three services without uninstalling; plists stay, services relaunch at next login or `install`.
- `status`: prints run state per service.

Disable auto-start at login without uninstalling:

```sh
launchctl disable gui/$(id -u)/com.devartslab.session-voice-api
launchctl disable gui/$(id -u)/com.devartslab.session-voice-web
launchctl disable gui/$(id -u)/com.devartslab.session-voice-tunnel
```

- Disabled services stay off across logins; `install` fails with `Bootstrap failed: 5` while disabled.
- Re-enable: same commands with `enable` instead of `disable`, then `scripts/launchd.sh install`.
- Local UI: http://localhost:4180.
- Tunnel UI: https://voice.devartslab.com.
- `:8000`: API-only.

Manual development:

```sh
.venv/bin/uvicorn app:app --port 8000
pnpm --dir web dev
```

## LAN access

- `scripts/serve-lan.sh`: binds `0.0.0.0`.
- Token: uses `SESSION_VOICE_TOKEN` from `.env.local` when set; otherwise generates one per run.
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

| Endpoint                         | Purpose                                                           |
| -------------------------------- | ----------------------------------------------------------------- |
| `GET /api/agent`                 | Ensure the ElevenLabs convai agent exists; return `agentId`.      |
| `GET/POST/DELETE /api/sessions`  | Session library CRUD.                                             |
| `GET /api/scribe-token`          | Mint a single-use realtime Scribe token.                          |
| `GET /api/transcribe/providers`  | Report transcription provider availability.                       |
| `POST /api/transcribe`           | Transcribe multipart audio with local faster-whisper.             |
| `GET /api/llm/providers`         | List OpenRouter and Ollama reader models.                         |
| `POST /api/llm/chat`             | Reader chat completion; optional `provider` and `model`.          |
| `GET /api/quota`                 | ElevenLabs credit usage, remaining credits, reset time.           |
| `POST /api/notes`                | Write markdown to `notes/`.                                       |
| `POST /api/instructions`         | Queue an instruction for a Devin session.                         |
| `GET /api/outbox`                | List queued, approved, processing, sent, and failed instructions. |
| `POST /api/outbox/{id}/approve`  | Approve one queued instruction for worker dispatch.               |
| `POST /api/outbox/{id}/send`     | Manually dispatch or retry one instruction.                       |
| `POST /api/transcripts`          | Save transcript markdown to `transcripts/`.                       |
| `GET /api/devin/workdirs`        | List sibling git repos and saved Devin session ids.               |
| `POST /api/devin/session`        | Start or resume a Devin ACP bridge for a repo path.               |
| `POST /api/devin/chat`           | Send one text turn to a Devin session; return reply and activity. |
| `POST /api/devin/cancel`         | Cancel an in-flight Devin turn.                                   |
| `GET /api/devin/status`          | List live bridges: cwd, session id, alive state.                  |
| `POST /api/telegram/webhook`     | Telegram bot webhook; separate secret-gated channel.              |
| `POST /api/telegram/set-webhook` | Register the Telegram webhook.                                    |
