# session-voice

ElevenLabs voice app: talk through long text sessions instead of reading them, plus a live speech-to-text page for meeting or call audio.

## Stack

- Backend: FastAPI + uvicorn (`app.py`)
- Frontend: static HTML in `public/`, `@elevenlabs/client` via esm.sh CDN, no bundler
- UI: shadcn new-york tokens in `public/ui.css`
- SDK key: `ELEVENLABS_API_KEY` in `.env.local` (symlink to `config/env/projects/session-voice/.env.local`)
- Browser-mode brain: pick once in the UI select (persisted in localStorage, shared by both pages). Providers: OpenRouter (`LLM_API_KEY`/`LLM_BASE_URL`, or shell `OPENROUTER_API_KEY`; models from comma-separated `LLM_MODELS`) and Ollama (installed models auto-detected; `OLLAMA_BASE_URL`/`OLLAMA_MODEL` overrides). "Discuss" (ElevenLabs) buttons disable when quota is exhausted
- State: `data/*.json` (sessions, cached agent id, instruction outbox), gitignored

## Setup

```sh
scripts/bootstrap.sh
```

`bootstrap.sh` links `.env.local` to the workspace config store and creates `.venv` with deps installed. On a fresh checkout, put the key in `config/env/projects/session-voice/.env.local` or run `npx -y @elevenlabs/cli@latest onboard connect --env-path .env.local` through the symlink.

## Run

```sh
lsof -ti:8000 | xargs kill
.venv/bin/uvicorn app:app --port 8000 --reload
```

First line clears a stale listener if the port is busy. Requires a browser that can grant microphone access; open `http://localhost:8000` in Chrome or Safari.

## Pages

| Path               | Purpose                                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                | Paste session text (title auto-generated as `YYYY-MM-DD <llm title>` when left blank), start a spoken breakdown. "Discuss" uses the ElevenLabs agent (client tools: `save_note` writes to `notes/`, `send_instruction` queues to `data/outbox.json`); "Discuss (browser)" uses browser SpeechRecognition + SpeechSynthesis + `/api/llm/chat`, no ElevenLabs credits. |
| `/transcribe.html` | Realtime STT from mic or shared tab/system audio, via Scribe ("Share meeting audio"/"Use microphone") or browser SpeechRecognition ("Browser STT"). Saves to `transcripts/`.                                                                                                                                                                                         |

## API

| Endpoint                                    | Purpose                                               |
| ------------------------------------------- | ----------------------------------------------------- |
| `GET /api/agent`                            | Ensures the convai agent exists, returns `agentId`    |
| `GET/POST/DELETE /api/sessions`             | Session CRUD (`data/sessions.json`)                   |
| `GET /api/scribe-token`                     | Single-use realtime scribe token                      |
| `GET /api/llm/providers`                    | Available LLM providers + models (OpenRouter, Ollama) |
| `POST /api/llm/chat`                        | Chat completion; optional `provider` + `model`        |
| `GET /api/quota`                            | ElevenLabs credit usage, remaining, reset time        |
| `POST /api/notes`                           | Write markdown to `notes/`                            |
| `POST /api/instructions`, `GET /api/outbox` | Queue instructions for another agent session          |
| `POST /api/transcripts`                     | Save transcript markdown to `transcripts/`            |

## Quirks

Agent-facing operational notes (import ordering, TLS interception, quota gating, state layout): `.agents/AGENTS.md`.
