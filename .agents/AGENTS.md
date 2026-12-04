# Agent Guide

Voice companion for long sessions: FastAPI backend, static HTML frontend, ElevenLabs Conversational AI + Scribe realtime STT. Setup and run: README.md.

## Verify

- `curl localhost:8000/api/sessions` returns JSON
- `curl localhost:8000/api/quota` returns credits remaining; 0 blocks both features

## Non-obvious

- `truststore.inject_into_ssl()` must precede the `elevenlabs` import (corp TLS interception)
- `load_dotenv(".env.local")` must precede `from elevenlabs import ElevenLabs` (key read at import time)
- `.env.local` is a symlink into the workspace config store; real key lives in `config/env/projects/session-voice/`
- Agent id cached in `data/agent.json`; bump `config_version` in `app.py` to force a config update
- `notes/` is agent-written output, tracked; `data/`, `transcripts/` are runtime state, ignored
- Scrub `notes/` content before any public push
