# Product

<!-- impeccable:product-schema 1 -->

## Platform

adaptive

## Users

Single internal user: the lab operator. Session Voice is a personal voice companion for long working sessions — talking to Devin and dictating transcripts hands-free. Not a client deliverable; external quality bar still applies because it is the reference implementation for the lab's web pattern.

## Product Purpose

Keep a persistent voice channel to a Devin session while working away from the keyboard: speak a prompt, hear the reply, queue work for later, transcribe conversations. Success: a session stays alive across hours, outbox items dispatch themselves, and no credits are wasted when a free path (browser STT, OpenRouter, Ollama) is good enough.

## Positioning

Two surfaces, one engine. `app.py` (FastAPI) owns all state and integrations: ElevenLabs Conversational AI + Scribe realtime STT, browser Web Speech fallbacks, `devin acp` subprocess bridges, outbox, transcripts. The new `web/` app (vinext + Cloudflare, lab shadcn pattern) is the modern frontend over the same `/api/*`; `public/` is the legacy static frontend kept working until the migration completes.

## Operating Context

- Lab platform repo; inherits workspace truth from `~/projects/devartslab/PRODUCT.md`.
- Stack: FastAPI backend (port 8000) + vinext/Vite frontend (port 5173, proxies `/api`). Deploy: Cloudflare Worker for `web/`; backend port to a Worker is a deferred decision (D5 governs the frontend side).
- Design system: radix-nova corpus, neutral tokens, Geist Variable, `dal-theme-mode` — consumed from `@devartslab` registry, never re-derived.
- Devin continuity: `devin acp` subprocess per repo cwd, sessions persisted in `data/devin-sessions.json` for per-repo resume.
- Secrets: `.env.local` symlinks into the workspace config store; nothing secret-shaped may live in the repo.

## Capabilities and Constraints

- Voice replies are spoken, not read: 1-3 short sentences, no lists or dumps in TTS paths (AGENTS.md response style is contract, not preference).
- ElevenLabs quota is finite: always keep the free browser-STT/Discuss paths working; `/api/quota` at 0 must degrade, not break.
- `web/` only talks to `app.py` through `/api/*` — frontend never touches ElevenLabs, Devin, or the filesystem directly.
- Response parsing is typed: `lib/api.ts` zod schemas are the contract for every endpoint; no untyped fetch.

## Brand Commitments

Internal tool: follows lab tokens and component corpus exactly; no app-specific palette, font, or chrome. Voice/status affordances (live dot, session metadata) are the only sanctioned deviations from stock components.
