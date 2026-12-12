# Project context

- Updated: 2026-12-09
- Repository or folder: DevArtsLab/session-voice
- Visibility: public
- Context confidence: verified

## Purpose

Voice front-end for Devin: turns spoken or typed instructions into real Devin
coding-session turns, reads long sessions aloud, and transcribes meeting or
call audio.

## Current state

FastAPI backend (`app.py`, port 8000) plus a web UI served by Vite preview on
port 4180. `devin_bridge.py` wraps `devin acp` sessions over JSON-RPC stdio and
auto-approves permission prompts. `feat/devin-voice` merged to main via PR #2
(2026-12-05); PR #1 auto-merged as subset. Tracked under Linear DEV-211
(In Progress); hardening items closed in DEV-216.

## Technology and architecture

- Python backend (Ruff lint/format/pre-commit per DEV-221), FastAPI + uvicorn.
- Web frontend: Vite, workerd-based edge preview.
- Optional cloudflared tunnel (`~/.cloudflared/session-voice.yml`) for remote
  access.
- Local launchd agents `com.devartslab.session-voice-{api,web,tunnel}` can
  start the stack at login; currently disabled on the primary machine,
  started on demand via `launchctl kickstart`.

## Key locations

- `app.py`: API entry point.
- `devin_bridge.py`: Devin ACP bridge.
- `web/`: frontend source.
- `Makefile`: local run targets.

## Sources

- https://github.com/DevArtsLab/session-voice
- https://linear.app/devartslab/issue/DEV-211
