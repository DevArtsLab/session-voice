# session-voice

Voice front-end for Devin plus a session reader and live transcription. Talk to a real Devin coding session hands-free, discuss long text sessions instead of reading them, and transcribe meeting or call audio.

## Stack

- Backend: FastAPI + uvicorn in `app.py`; owns state, credentials, Devin ACP bridges, outbox delivery, notes, and transcripts. `devin_bridge.py` wraps `devin acp` as newline-delimited JSON-RPC over stdio.
- Frontend: vinext app in `web/`; the only browser UI. Local app: http://localhost:4180. API: http://localhost:8000.
- Talk to Devin uses Devin itself as the brain.
- Browser voice paths use browser SpeechRecognition and SpeechSynthesis. ElevenLabs paths use `ELEVENLABS_API_KEY` from `.env.local` and stop when quota is exhausted.
- Runtime output lives in gitignored `data/`, `notes/`, and `transcripts/`.

Architecture and pipeline detail: `docs/architecture.md`. Agent-facing operational notes: `AGENTS.md`.

## Setup

```sh
scripts/bootstrap.sh
```

`bootstrap.sh` links `.env.local` to the workspace config store, creates `.venv` with dependencies, and installs Ruff pre-commit hooks when the local git hook path allows it. On a fresh checkout, put the key in `config/env/projects/session-voice/.env.local` or run this through the symlink:

```sh
npx -y @elevenlabs/cli@latest onboard connect --env-path .env.local
```

## Run

```sh
scripts/launchd.sh install
scripts/launchd.sh restart
```

`install` writes and loads three LaunchAgents: api on `:8000`, web on `:4180`, and the Cloudflare tunnel. macOS starts them at login and keeps them alive. `restart` rebuilds `web/` and restarts all three services.

Open http://localhost:4180 locally or https://voice.devartslab.com through the tunnel. Port `:8000` is API-only; the old browser UI at that port was removed.

Manual development:

```sh
.venv/bin/uvicorn app:app --port 8000
pnpm --dir web dev
```

## LAN access

`scripts/serve-lan.sh` binds `0.0.0.0` and uses `SESSION_VOICE_TOKEN` from `.env.local` when set, otherwise it generates one per run. It prints local and LAN URLs plus the token. Every `/api/*` route then requires `Authorization: Bearer <token>`; open the printed `?token=` URL once per device or enter the token when prompted. Mic and voice require a secure context, so other devices get typed input unless the app is served over HTTPS.

## Pages

| Path          | Purpose |
| ------------- | ------- |
| `/`           | Talk to Devin in a selected repo; save long text sessions and discuss them through the selected reader engine; review and approve queued instructions; save conversation transcripts. |
| `/transcribe` | Realtime speech-to-text from mic or shared tab/system audio through ElevenLabs Scribe, browser speech recognition, or local faster-whisper; save transcripts. |

Reader-engine scope: the engine and model selects on `/` affect only session-reader Discuss buttons. OpenRouter is a cloud provider; Ollama is local.

Local Whisper scope: audio chunks are uploaded from the browser to this app's FastAPI backend for transcription. In the standard local install that backend is `127.0.0.1:8000`; audio is not sent to a transcription cloud.

## API

| Endpoint | Purpose |
| -------- | ------- |
| `GET /api/agent` | Ensure the ElevenLabs convai agent exists; return `agentId`. |
| `GET/POST/DELETE /api/sessions` | Session library CRUD. |
| `GET /api/scribe-token` | Mint a single-use realtime Scribe token. |
| `GET /api/transcribe/providers` | Report transcription provider availability. |
| `POST /api/transcribe` | Transcribe multipart audio with local faster-whisper. |
| `GET /api/llm/providers` | List OpenRouter and Ollama reader models. |
| `POST /api/llm/chat` | Reader chat completion; optional `provider` and `model`. |
| `GET /api/quota` | ElevenLabs credit usage, remaining credits, reset time. |
| `POST /api/notes` | Write markdown to `notes/`. |
| `POST /api/instructions` | Queue an instruction for a Devin session. |
| `GET /api/outbox` | List queued, approved, processing, sent, and failed instructions. |
| `POST /api/outbox/{id}/approve` | Approve one queued instruction for worker dispatch. |
| `POST /api/outbox/{id}/send` | Manually dispatch or retry one instruction. |
| `POST /api/transcripts` | Save transcript markdown to `transcripts/`. |
| `GET /api/devin/workdirs` | List sibling git repos and saved Devin session ids. |
| `POST /api/devin/session` | Start or resume a Devin ACP bridge for a repo path. |
| `POST /api/devin/chat` | Send one text turn to a Devin session; return reply and activity. |
| `POST /api/devin/cancel` | Cancel an in-flight Devin turn. |
| `GET /api/devin/status` | List live bridges: cwd, session id, alive state. |
| `POST /api/telegram/webhook` | Telegram bot webhook; separate secret-gated channel. |
| `POST /api/telegram/set-webhook` | Register the Telegram webhook. |
