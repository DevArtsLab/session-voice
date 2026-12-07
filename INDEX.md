# INDEX.md - session-voice

> Single source of truth for what lives in this repository.
> Regenerate when files or folders are added, removed, or substantially rewritten.
>
> **Last updated:** 2026-12-07 at 4:21 PM EST

## Top-level

| Path | What it is |
| ---- | ---------- |
| `README.md` | Entry point: setup, run, access, page and API reference |
| `INDEX.md` | This index |
| `AGENTS.md` | Project-scope agent guide |
| `PRODUCT.md` | Product context and positioning |
| `LICENSE` | MIT, DevArts Lab |
| `SECURITY.md` | Disclosure contact, supported versions |
| `project.json` | Lab project manifest: slug, declared secret ids |
| `pyproject.toml` | Python project metadata and Ruff config |
| `Makefile` | `check`, `format`, `lint`, `verify` entrypoints |
| `.copier-answers.yml` | project-blueprint render record; enables `copier update` |
| `.pre-commit-config.yaml` | Ruff pre-commit hook config |
| `.sonarcloud.properties` | SonarCloud automatic-analysis config |
| `.gitignore` | Ignore rules |
| `.env.local` | Symlink to workspace config store env; never a real file |
| `.browser-ctl/` | Playwright-core helper for controlling a local Chrome debug session |
| `app.py` | FastAPI app: sessions, transcription, LLM reader, quota, notes, transcripts, outbox worker, Telegram channel |
| `devin_bridge.py` | Devin ACP subprocess bridge: JSON-RPC stdio, per-repo sessions, prompt serialization, permission auto-answer |
| `requirements.txt` | Python deps: fastapi, uvicorn, elevenlabs, python-dotenv, truststore |
| `scripts/` | `bootstrap.sh`, `launchd.sh`, `serve-lan.sh`, `verify.sh`, `reset-session.sh` |
| `web/` | vinext frontend: session voice page, live transcript page, shared browser voice engine, shadcn components |
| `docs/` | Design/onboarding docs: `architecture.md`, `onboarding-runbook.md`, `agent-prompt-draft.md` |
| `data/` | Runtime state (sessions, agent id, outbox); gitignored |
| `notes/` | Agent-written markdown notes (save_note tool output); gitignored |
| `transcripts/` | Saved live transcripts; gitignored |
