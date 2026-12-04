# Agent Guide

Voice companion for long sessions: FastAPI backend, static HTML frontend, ElevenLabs Conversational AI + Scribe realtime STT. Setup and run: README.md.

## Verify

- `curl localhost:8000/api/sessions` returns JSON
- `curl localhost:8000/api/quota` returns credits remaining; 0 blocks ElevenLabs paths only
- `curl -X POST localhost:8000/api/llm/chat -H 'Content-Type: application/json' -d '{"system":"t","messages":[{"role":"user","content":"hi"}]}'` returns `{"reply": ...}`; 503 means `LLM_API_KEY` unset

## Non-obvious

- `truststore.inject_into_ssl()` must precede the `elevenlabs` import (corp TLS interception)
- `load_dotenv(".env.local")` must precede `from elevenlabs import ElevenLabs` (key read at import time)
- `.env.local` is a symlink into the workspace config store; real key lives in `config/env/projects/session-voice/`
- Agent id cached in `data/agent.json`; bump `config_version` in `app.py` to force a config update
- `notes/`, `data/`, `transcripts/` are agent/user runtime output, all gitignored; tracked docs live in `docs/`
- Free paths (no ElevenLabs credits): "Discuss free" on `/` and "Browser STT" on `/transcribe.html` use Web Speech API + `/api/llm/chat` (defaults to OpenRouter via `LLM_*` env vars)
