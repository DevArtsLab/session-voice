# session-voice

Voice front-end for Devin plus an ElevenLabs session reader: talk to a real Devin coding session hands-free ("Talk to Devin"), talk through long text sessions instead of reading them, and a live speech-to-text page for meeting or call audio.

## Stack

- Backend: FastAPI + uvicorn (`app.py`), `devin_bridge.py` wraps `devin acp` (JSON-RPC over stdio) so Devin itself is the conversational brain — voice turns are real Devin session turns with full tool access in the target repo
- Frontend: vinext app in `web/` (lab shadcn pattern), vite preview on :4180; no other frontend exists
- SDK key: `ELEVENLABS_API_KEY` in `.env.local` (symlink to `config/env/projects/session-voice/.env.local`)
- Browser-mode brain: pick once in the UI select (persisted in localStorage, shared by both pages). Providers: OpenRouter (`LLM_API_KEY`/`LLM_BASE_URL`, or shell `OPENROUTER_API_KEY`; models from comma-separated `LLM_MODELS`) and Ollama (installed models auto-detected; `OLLAMA_BASE_URL`/`OLLAMA_MODEL` overrides). "Discuss" (ElevenLabs) buttons disable when quota is exhausted
- State: `data/*.json` (sessions, cached agent id, instruction outbox), gitignored
- Outbox worker: a daemon thread drains `queued` outbox items into a Devin session (`queued -> processing -> sent | failed`); target repo = live bridge named like the item's `session`, else sibling dir, else `OUTBOX_TARGET_CWD`, else server cwd. Poll: `OUTBOX_POLL_SECONDS` (3s default)
- Runtime files (`notes/`, `transcripts/`) are named `YYYY-MM-DD_HH-MM-SS-<slug>.md` so they sort chronologically

## Setup

```sh
scripts/bootstrap.sh
```

`bootstrap.sh` links `.env.local` to the workspace config store, creates `.venv` with deps installed, and installs Ruff pre-commit hooks when the local git hook path allows it. On a fresh checkout, put the key in `config/env/projects/session-voice/.env.local` or run `npx -y @elevenlabs/cli@latest onboard connect --env-path .env.local` through the symlink.

## Run

```sh
scripts/launchd.sh install   # api :8000 + web :4180 + tunnel, start at login
scripts/launchd.sh restart   # rebuilds web/; doubles as deploy
```

App: http://localhost:4180 local, https://voice.devartslab.com public. Manual dev: `.venv/bin/uvicorn app:app --port 8000` plus `pnpm dev` in `web/`.

To also reach it from other devices on the same network: `scripts/serve-lan.sh` binds `0.0.0.0` and uses `SESSION_VOICE_TOKEN` (pinned in `.env.local`, else generated per run), printing both URLs plus the token. Every `/api/*` route then requires `Authorization: Bearer <token>`; open the printed `?token=` URL once per device (it stores the token) or enter it when prompted. Unset = open (localhost dev). Mic/voice only works over a secure context, so other devices get typed input unless the app is served over HTTPS.

## Pages

| Path               | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                | "Talk to Devin" starts a voice conversation with a persistent Devin session in the chosen repo (browser STT + TTS, no ElevenLabs credits; Devin edits code as you talk). Below: paste session text (title auto-generated as `YYYY-MM-DD <llm title>` when left blank), start a spoken breakdown. "Discuss" uses the ElevenLabs agent (client tools: `save_note` writes to `notes/`, `send_instruction` queues to `data/outbox.json`); "Discuss (browser)" uses browser SpeechRecognition + SpeechSynthesis + `/api/llm/chat`, no ElevenLabs credits. "Save transcript" writes the conversation log to `transcripts/`; also auto-saves on End/disconnect. |
| `/transcribe` | Realtime STT from mic or shared tab/system audio, via Scribe ("Share meeting audio"/"Use microphone") or browser SpeechRecognition ("Browser STT"). Saves to `transcripts/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## API

| Endpoint                                    | Purpose                                                                                       |
| ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET /api/agent`                            | Ensures the convai agent exists, returns `agentId`                                            |
| `GET/POST/DELETE /api/sessions`             | Session CRUD (`data/sessions.json`)                                                           |
| `GET /api/scribe-token`                     | Single-use realtime scribe token                                                              |
| `GET /api/llm/providers`                    | Available LLM providers + models (OpenRouter, Ollama)                                         |
| `POST /api/llm/chat`                        | Chat completion; optional `provider` + `model`                                                |
| `GET /api/quota`                            | ElevenLabs credit usage, remaining, reset time                                                |
| `POST /api/notes`                           | Write markdown to `notes/`                                                                    |
| `POST /api/instructions`, `GET /api/outbox` | Queue instructions for another agent session                                                  |
| `POST /api/outbox/{id}/send`                | Manually dispatch (or retry) one queued/failed instruction to a Devin session                 |
| `POST /api/transcripts`                     | Save transcript markdown to `transcripts/`                                                    |
| `GET /api/devin/workdirs`                   | Sibling git repos for the picker; flags repos with a saved Devin session                      |
| `POST /api/devin/session`                   | Spawn `devin acp` for a repo path (empty = server cwd); resumes the repo's saved session via `session/load`, else `session/new`; returns `sessionId` + `resumed` |
| `POST /api/devin/chat`                      | One voice turn: sends user text to the Devin session, returns `{reply, activity, stopReason}` |
| `GET /api/devin/status`                     | Live bridges: cwd, sessionId, alive                                                           |

## Quirks

Pipeline diagrams and component roles: `docs/architecture.md`. Agent-facing operational notes (import ordering, TLS interception, quota gating, state layout): `.agents/AGENTS.md`.
