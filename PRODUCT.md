# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Users

- Individual operators running a self-hosted voice companion on their own machine.
- Session Voice is a personal tool for long working sessions: talking to Devin, queuing coding instructions, and dictating transcripts hands-free.

## Product Purpose

- Keep a persistent voice channel to a Devin session while working away from the keyboard: speak a prompt, hear the reply, queue work for later, transcribe conversations.
- Success: a session stays alive across hours, approved outbox items dispatch themselves, and no credits are wasted when a free path (browser STT, OpenRouter, Ollama) is good enough.

## Positioning

- Two surfaces, one engine.
- The FastAPI backend (`app.py` wiring domain routers) owns all state and integrations: ElevenLabs Conversational AI + Scribe realtime STT, browser Web Speech fallbacks, `devin acp` subprocess bridges, outbox, transcripts.
- The `web/` app (vinext + Cloudflare, shadcn pattern) is the only frontend over the backend HTTP API.

## Operating Context

- Self-contained public repository; the checkout can live anywhere.
- Stack: FastAPI backend + vinext/Vite frontend; `web/` proxies browser calls through the backend API. Deploy: Cloudflare Worker for `web/`; the backend origin is configured through `API_ORIGIN`.
- Folder discovery: git checkouts directly under `SESSION_VOICE_REPOS_ROOT`, defaulting to the checkout's parent directory; Choose folder can add any backend directory.
- Design system: public radix-nova corpus, neutral tokens, Geist Variable, vendored components.
- Devin continuity: `devin acp` subprocess per repo cwd, sessions persisted in `data/devin-sessions.json` for per-repo resume.
- Secrets: `.env.local` is untracked local configuration; nothing secret-shaped may live in the repo.

## Capabilities and Constraints

- Voice replies are spoken, not read: 1-3 short sentences, no lists or dumps in TTS paths (AGENTS.md response style is contract, not preference).
- ElevenLabs quota is finite: always keep the free browser-STT/Discuss paths working; exhausted quota must degrade, not break.
- Queued instructions wait for human approval before the outbox worker dispatches them.
- `web/` only talks to `app.py` through the backend API: frontend never touches ElevenLabs, Devin, or the filesystem directly.
- Response parsing is typed: `web/lib/api.ts` re-exports zod schemas generated into `web/lib/api.gen.ts` from the OpenAPI spec; no untyped fetch.

## Brand Commitments

- Single-purpose local-first tool: stock radix-nova tokens and component corpus; no app-specific palette, font, or chrome.
- Voice/status affordances (live dot, session metadata) are the only sanctioned deviations from stock components.
