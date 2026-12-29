# Agent Guide

- Voice companion for long sessions: FastAPI backend, vinext frontend in `web/`, ElevenLabs Conversational AI + Scribe realtime STT.
- Setup and run: README.md.
- `app.py` is the composition root (bootstrap + lifespan + middleware); domain code lives in packages: `voice` (ElevenLabs agent), `devin` (`bridge`/`runtime`/`api`, the ACP bridges), `outbox` (instruction queue), `llm` (providers + tool loop), `transcribe`, `telegram`, `files` (notes/transcripts/sessions), `tts` (Piper synthesis), `core` (`models`, `auth`, `store` paths + JSON helpers, `prompts`); `secretstore.py` stays at root as a CLI utility.

## Response style

- Voice interface, no stop button: keep replies to 1-3 short sentences.
- Never dump lists, long summaries, or large text bodies.
- Offer details, let the user ask.
- Chat output doubles as a readable transcript: one sentence per line, bullet points for multi-fact replies, no paragraph blobs.

## Verify

- `make check` runs Ruff lint/format checks, typechecks, and builds `web/`; `make verify` (or `scripts/verify.sh [--devin]`) runs these API checks against a running server
- `curl localhost:8000/api/sessions` returns JSON
- `curl localhost:8000/api/quota` returns credits remaining; 0 blocks ElevenLabs paths only
- `curl -X POST localhost:8000/api/llm/chat -H 'Content-Type: application/json' -d '{"system":"t","messages":[{"role":"user","content":"hi"}]}'` returns `{"reply": ...}`; 503 means `LLM_API_KEY` unset
- `curl -X POST localhost:8000/api/devin/session -H 'Content-Type: application/json' -d '{}'` returns `{"sessionId": ...}` (~8s; MCP servers warm up), then `POST /api/devin/chat` with `{"text":"..."}` returns `{"reply": ...}`; `POST /api/devin/cancel` sends `session/cancel` for an in-flight turn

## Non-obvious

- `truststore.inject_into_ssl()` must precede the `elevenlabs` import (corp TLS interception)
- `load_dotenv(".env.local")` must precede `from elevenlabs import ElevenLabs` (key read at import time)
- `.env.local` is untracked local configuration; it may be a real file or a user-managed symlink
- Agent id cached in `data/agent.json`; bump `AGENT_CONFIG_VERSION` in `voice/api.py` to force a config update. Agent model/voice: `ELEVENLABS_AGENT_LLM`, `ELEVENLABS_VOICE_ID`; Scribe STT model: `SCRIBE_MODEL` (served via `/api/scribe-token`)
- `notes/`, `data/`, `transcripts/` are agent/user runtime output, all gitignored; tracked docs live in `docs/`
- `prompts.json` is the single prompt source for every voice path; `core/prompts.py` expands `{fragment}` placeholders server-side, the web client fetches expanded prompts via `GET /api/prompts`, and `{{var}}` placeholders are ElevenLabs dynamic variables
- Browser-speech paths (no ElevenLabs credits): Web Speech API + `/api/llm/chat`; the vinext app in `web/` is the only frontend
- Web frontend provider architecture: `web/lib/providers/registry.ts` is the single source of truth for providers (devin, elevenlabs, openrouter, ollama) — capabilities, labels, engine lanes. The shell (`web/app/session-voice-client.tsx`) renders all dropdowns generically from capabilities and dispatches into provider runtimes through the `ShellServices` interface (`web/lib/providers/shell.ts`); provider logic lives in `devin.ts` / `elevenlabs.ts` / `assistant.ts` (openrouter + ollama share the assistant engine), with zustand stores for devin/elevenlabs state. Removing a registry entry disables a provider cleanly; adding one is one registry entry plus one runtime module. Pure helpers tested with vitest (`pnpm test` in `web/`)
- Local STT: `POST /api/transcribe` (multipart audio) runs faster-whisper locally — lazy-loads `WHISPER_MODEL` (default `base`) on first call. `/api/transcribe/providers` reports availability; the transcribe page cycles MediaRecorder every 8s for near-realtime output
- LLM providers: `openrouter` (env keys) and `ollama`. Ollama calls native `/api/chat` with `think:false` — skips chain-of-thought; the `/v1` route is ~25x slower. Providers hide Ollama models whose `/api/show` capabilities omit `tools`
- `/api/llm/chat` with `tools:true` runs a read-only tool loop (max 6 rounds):
  - `list_files` browses dirs; `read_file` is paged (`start_line`/`max_lines`); `search_files` runs regex in a timeout-bound worker process (skips .git/node_modules/dist/venvs, 100-match cap) under `SESSION_VOICE_REPOS_ROOT` only.
  - All writes and commands go through `send_instruction` to the outbox (still needs approval).
  - `tools:true` requires an explicit repo `cwd`; with a repo selected, the browser voice loop passes both so the talk model can browse and hand any change to Devin. No-repo chat passes no file tools.
- `devin/bridge.py`: one `devin acp` subprocess per repo cwd, newline-delimited JSON-RPC on stdio; cwd must be this checkout, the repos root, a direct child of that root, or a saved explicit workdir, with at most `DEVIN_MAX_BRIDGES` live bridges (default 8).
  - Replies = concatenated `agent_message_chunk` session/updates; `agent_thought_chunk` is reasoning, never spoken.
  - Non-JSON log lines on stdout are skipped.
  - `session/request_permission` follows the effective permission mode: `readonly` rejects, `ask` uses the Telegram approval hook when attached and rejects otherwise, `auto` allows. The saved mode in `data/permission-mode.txt` is re-read before every prompt; default is `ask`.
  - Devin session history lives in Devin's own DB, not in `data/*.json`.
  - `bridge.prompt` is serialized per bridge (`_prompt_lock`): one ACP turn at a time.
- Per-repo session continuity: `data/devin-sessions.json` maps abs cwd -> sessionId.
  - New bridges try `session/load` (works only after the session has at least one turn; empty sessions return "Session not found") then fall back to `session/new`.
  - `session/load` replays history as session/update notifications, drained harmlessly by `_prompt_turn`.
- Folder picker: `GET /api/devin/dirs` browses backend directories; `POST /api/devin/workdirs` remembers picks in `data/devin-workdirs.json`, and `GET /api/devin/workdirs` includes them.
- Outbox item lifecycle: `queued -> approved -> processing -> sent | failed`.
  - `queued` items never auto-deliver: a human must approve (`POST /api/outbox/{id}/approve`, the "Approve & send" button) before `_outbox_worker` dispatches.
  - `POST /api/outbox/{id}/send` is direct manual dispatch only for `approved` or retried `failed` items; it always uses the item target and ignores caller-supplied cwd.
  - Restart requeues stale `processing` back to `approved`.
  - Target repo: live bridge whose dirname matches `session`, else a directory named `session` under `SESSION_VOICE_REPOS_ROOT` (default: checkout parent). Items without a session may use `OUTBOX_TARGET_CWD`; named targets that resolve nowhere fail instead of falling back.
  - Poll interval: `OUTBOX_POLL_SECONDS` (default 3).
- Conversation transcripts save as `transcripts/YYYY-MM-DD_HH-MM-SS-conversation-<slug>.md`; STT saves as `...-live-transcript.md`; notes as `notes/YYYY-MM-DD_HH-MM-SS-<slug>.md` — all sort chronologically
- Public access: `AUTH_MODE` (`access` | `token` | `local`, auto-detected when unset; missing config hard-fails).
  - `access` mode: remote requests need a valid `Cf-Access-Jwt-Assertion` JWT AND the `cf-connecting-ip` tunnel header; loopback stays open for local dev.
  - `token` mode: every `/api/*` call needs `Authorization: Bearer $SESSION_VOICE_TOKEN` (hmac.compare_digest).
  - `local`: loopback only.
  - Denials log `auth deny:` lines without token values.
- Secrets resolve env -> macOS Keychain (root `secretstore.py`, service `session-voice`, account = var name); `python secretstore.py set NAME` stores, `check NAME` reports source. Resolution runs before the `elevenlabs` import, so Keychain-only `ELEVENLABS_API_KEY` works
- Telegram channel: only the exact `/api/telegram/webhook` path skips auth and it fails closed without `TELEGRAM_WEBHOOK_SECRET` + `TELEGRAM_CHAT_IDS`; other env: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CWD`, `SESSION_VOICE_PUBLIC_URL`; `/api/telegram/set-webhook` uses normal auth
- Agent-generated content writes only to `notes/`, `transcripts/`, `data/` (all gitignored).
  - Docs (README, PRODUCT, AGENTS) change only when the architecture they describe changes.
  - Never log progress or session notes in tracked files or new top-level docs.
