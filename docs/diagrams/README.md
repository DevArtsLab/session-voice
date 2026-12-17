# Diagrams

Animated SVG architecture diagrams. Self-contained: dark mode via
`prefers-color-scheme`, reduced-motion safe, no external assets.

| File                     | Shows                                            |
| ------------------------ | ------------------------------------------------ |
| `topology.svg`           | whole system, through-backend vs around-backend  |
| `talk-to-devin.svg`      | voice -> ACP bridge -> devin acp -> spoken reply |
| `discuss-elevenlabs.svg` | convai websocket + client-tool callbacks         |
| `browser-voice.svg`      | reader chat brains + tool loop                   |
| `transcribe.svg`         | Scribe / browser / whisper STT paths             |
| `outbox.svg`             | instruction lifecycle state machine              |
| `state-ownership.svg`    | which layer owns which state                     |
| `access-boundary.svg`    | auth middleware decision flow                    |

Regenerate all: `make diagrams` (or `python3 scripts/gen-arch-diagrams.py`).
Style, helpers, and layout live in that script; edit it, never the SVGs.

Inkscape loop: edit a copy visually, then
`python3 scripts/gen-arch-diagrams.py --import <file>.svg` prints the
generator calls for every object; paste them into the diagram function and
regenerate. Flow dots are skipped - re-add `dot()` calls by hand.

Command panel: `python3 scripts/diagram-panel.py [port]` serves `panel.html`
on loopback, default http://localhost:8765, with buttons for the frequent
commands above.
`vendor/` holds the panel's MIT-licensed UI kit (uiui) and icon sprite.
