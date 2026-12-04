# INDEX.md - session-voice

> Single source of truth for what lives in this repository.
> Regenerate when files or folders are added, removed, or substantially rewritten.
>
> **Last updated:** 2026-12-04

## Top-level

| Path                  | What it is                                                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`           | Entry point                                                                                                                                     |
| `INDEX.md`            | This index                                                                                                                                      |
| `AGENTS.md`           | Pointer to `.agents/AGENTS.md`                                                                                                                  |
| `.agents/`            | Project-scope agent guide                                                                                                                       |
| `.gitignore`          | Ignore rules                                                                                                                                    |
| `LICENSE`             | MIT, DevArts Lab                                                                                                                                |
| `SECURITY.md`         | Disclosure contact, supported versions                                                                                                          |
| `project.json`        | Lab project manifest: slug, declared secret ids                                                                                                 |
| `.copier-answers.yml` | project-blueprint render record; enables `copier update`                                                                                        |
| `.env.local`          | Symlink to workspace config store env; never a real file                                                                                        |
| `app.py`              | FastAPI app: sessions API, agent ensure, scribe tokens, quota, outbox                                                                           |
| `public/`             | Static UI: `index.html` (voice sessions), `transcribe.html` (live STT), `browser-voice.js` (shared browser-voice engine), `ui.css` (shadcn tokens) |
| `requirements.txt`    | Python deps: fastapi, uvicorn, elevenlabs, python-dotenv, truststore                                                                            |
| `scripts/`            | `bootstrap.sh` env-store link                                                                                                                   |
| `docs/`               | Design/onboarding docs: `onboarding-runbook.md`, `agent-prompt-draft.md`                                                                        |
| `data/`               | Runtime state (sessions, agent id, outbox); gitignored                                                                                          |
| `notes/`              | Agent-written markdown notes (save_note tool output); gitignored                                                                                |
| `transcripts/`        | Saved live transcripts; gitignored                                                                                                              |
