# INDEX.md - session-voice

> Single source of truth for what lives in this repository.
> Regenerate when files or folders are added, removed, or substantially rewritten.
>
> **Last updated:** 2026-12-11 at 3:00 AM EST

## Top-level

| Path                       | What it is                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`                | Entry point: setup, run, access, page and API reference                                                                                                                                   |
| `INDEX.md`                 | This index                                                                                                                                                                                |
| `AGENTS.md`                | Project-scope agent guide                                                                                                                                                                 |
| `PRODUCT.md`               | Product context and positioning                                                                                                                                                           |
| `LICENSE`                  | MIT, DevArts Lab                                                                                                                                                                          |
| `SECURITY.md`              | Disclosure contact, supported versions                                                                                                                                                    |
| `project.json`             | Lab project manifest: slug, declared secret ids                                                                                                                                           |
| `pyproject.toml`           | Python project metadata and Ruff config                                                                                                                                                   |
| `Makefile`                 | `check`, `format`, `lint`, `verify`, `diagrams`, `install`, `test`, `validate` entrypoints                                                                                                |
| `.copier-answers.yml`      | project-blueprint render record; enables `copier update`                                                                                                                                  |
| `.pre-commit-config.yaml`  | Ruff pre-commit hook config                                                                                                                                                               |
| `.sonarcloud.properties`   | SonarCloud automatic-analysis config                                                                                                                                                      |
| `.gitignore`               | Ignore rules                                                                                                                                                                              |
| `.env.local`               | Untracked local env file; may be a user-managed symlink                                                                                                                                   |
| `app.py`                   | FastAPI composition root: env/keychain bootstrap, auth middleware, lifespan, router wiring                                                                                                |
| `models.py`                | Pydantic request/response models (the OpenAPI contract for `web/lib/api.gen.ts`)                                                                                                          |
| `store.py`                 | Paths, JSON file helpers, repos-root resolution                                                                                                                                           |
| `auth.py`                  | Auth modes (access/token/local) + bearer/CF-Access middleware                                                                                                                             |
| `voice.py`                 | ElevenLabs client, conversational agent config, scribe token, quota                                                                                                                       |
| `devin_runtime.py`         | Devin bridge registry: per-cwd ACP bridges, session persistence, CLI sessions DB reads                                                                                                    |
| `devin_api.py`             | `/api/devin/*` endpoints: session lifecycle, workdirs, chat, cancel                                                                                                                       |
| `outbox.py`                | Instruction outbox: queue model, approval lifecycle, delivery worker                                                                                                                      |
| `llm.py`                   | LLM providers (openrouter/ollama), read-only voice tool loop (list/read/search/outbox)                                                                                                    |
| `transcribe.py`            | Local faster-whisper transcription endpoints                                                                                                                                              |
| `telegram_api.py`          | Telegram bot: webhook, voice replies via piper, permission prompts                                                                                                                        |
| `files_api.py`             | Notes, transcripts, session CRUD endpoints                                                                                                                                                |
| `devin_bridge.py`          | Devin ACP subprocess bridge: JSON-RPC stdio, per-repo sessions, prompt serialization, permission auto-answer                                                                              |
| `pyproject.toml`/`uv.lock` | Python deps + ruff config; managed by uv (`uv sync`, `.python-version` pins the interpreter)                                                                                              |
| `scripts/`                 | Portable setup, launchd, LAN, verification, session-reset, diagram + showcase generators, and command-panel scripts                                                                       |
| `web/`                     | vinext frontend: session voice page, live transcript page, shared browser voice engine, shadcn components                                                                                 |
| `docs/`                    | Design/onboarding docs: `architecture.md`, `onboarding-runbook.md`, `agent-prompt-draft.md`, `showcase.html` (generated presentation page), `diagrams/` (generated animated SVGs + panel) |
| `data/`                    | Runtime state (sessions, agent id, outbox); gitignored                                                                                                                                    |
| `notes/`                   | Agent-written markdown notes (save_note tool output); gitignored                                                                                                                          |
| `transcripts/`             | Saved live transcripts; gitignored                                                                                                                                                        |
