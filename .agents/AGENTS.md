# Agent Guide

Voice companion for long sessions: FastAPI backend, static HTML frontend, ElevenLabs Conversational AI + Scribe realtime STT. Setup and run: README.md.

## Verify

- `curl localhost:8000/api/sessions` returns JSON
- `curl localhost:8000/api/quota` returns credits remaining; 0 blocks ElevenLabs paths only
- `curl -X POST localhost:8000/api/llm/chat -H 'Content-Type: application/json' -d '{"system":"t","messages":[{"role":"user","content":"hi"}]}'` returns `{"reply": ...}`; 503 means `LLM_API_KEY` unset
- `curl -X POST localhost:8000/api/devin/session -H 'Content-Type: application/json' -d '{}'` returns `{"sessionId": ...}` (~8s; MCP servers warm up), then `POST /api/devin/chat` with `{"text":"..."}` returns `{"reply": ...}`

## Non-obvious

- `truststore.inject_into_ssl()` must precede the `elevenlabs` import (corp TLS interception)
- `load_dotenv(".env.local")` must precede `from elevenlabs import ElevenLabs` (key read at import time)
- `.env.local` is a symlink into the workspace config store; real key lives in `config/env/projects/session-voice/`
- Agent id cached in `data/agent.json`; bump `config_version` in `app.py` to force a config update
- `notes/`, `data/`, `transcripts/` are agent/user runtime output, all gitignored; tracked docs live in `docs/`
- Browser-speech paths (no ElevenLabs credits): "Discuss (browser)" on `/` and "Browser STT" on `/transcribe.html` use Web Speech API + `/api/llm/chat`; the shared engine is `public/browser-voice.js` (extract this file + the endpoint to reuse in another app)
- LLM providers: `openrouter` (env keys) and `ollama`. Ollama calls native `/api/chat` with `think:false` — skips chain-of-thought; the `/v1` route is ~25x slower
- `devin_bridge.py`: one `devin acp` subprocess per repo cwd, newline-delimited JSON-RPC on stdio. Replies = concatenated `agent_message_chunk` session/updates; `agent_thought_chunk` is reasoning, never spoken. Non-JSON log lines on stdout are skipped. `session/request_permission` is auto-answered with the first `allow*` option — without that the turn hangs silently. Devin session history lives in Devin's own DB (resumable with `devin -r <sessionId>`), not in `data/*.json`
- Conversation transcripts save as `transcripts/YYYY-MM-DD_HH-MM-SS-conversation-<slug>.md`; STT saves as `...-live-transcript.md`; notes as `notes/YYYY-MM-DD_HH-MM-SS-<slug>.md` — all sort chronologically
