# Architecture

How the moving parts connect: what talks to what, which traffic flows through
the backend versus around it, and who owns which state. Setup, env vars, page
descriptions, and the endpoint list live in `README.md`; operational gotchas
live in `AGENTS.md`. This file does not repeat them.

Animated SVG versions of each diagram below live in `diagrams/` (dark-mode
aware, reduced-motion safe); regenerate with
`python3 scripts/gen-arch-diagrams.py`:

- [topology](diagrams/topology.svg)
- [talk to Devin](diagrams/talk-to-devin.svg)
- [discuss a session: ElevenLabs](diagrams/discuss-elevenlabs.svg)
- [discuss a session: browser voice](diagrams/browser-voice.svg)
- [transcribe paths](diagrams/transcribe.svg)
- [outbox lifecycle](diagrams/outbox.svg)
- [state ownership](diagrams/state-ownership.svg)
- [access boundary](diagrams/access-boundary.svg)

## Topology

One uvicorn process (`app.py`) is the whole backend. It has exactly one
kind of child (`devin acp` subprocesses), one daemon thread (the outbox
worker), and three kinds of upstream peers.

```
                      +--------------------------------------------+
                      | uvicorn :8000 - app.py (single process)    |
                      | serves /api/* only                         |
                      +----+---------------+-----------+-----------+
        JSON-RPC stdio|               | HTTP      | HTTP
                      v               v           v
              devin acp           OpenRouter   Ollama (localhost)
              1 subprocess per    /chat/       /api/chat
              repo cwd            completions

browser <---websocket---> ElevenLabs ConvAI   (Discuss path)
browser <---websocket---> ElevenLabs Scribe   (transcribe path)
```

Two different integration styles, and the difference matters:

- **Through the backend**: Devin turns, LLM brain calls, all state CRUD.
  Browser -> FastAPI -> service. Credentials stay server-side.
- **Around the backend**: ElevenLabs audio. The browser opens a websocket
  straight to ElevenLabs; `app.py` is only a provisioning sidecar that
  mints the agent id, the single-use Scribe token, quota info, and the
  endpoints the agent's client tools call back into (`/api/notes`,
  `/api/instructions`).

Consequence: killing the backend never drops an in-flight ElevenLabs
conversation's audio, but it does kill every Devin bridge, since `devin acp`
is its child process.

## Pipelines

### Talk to Devin

```
mic -> browser SpeechRecognition
    -> POST /api/devin/chat {text, cwd}
    -> AcpBridge.prompt() -> session/prompt on stdio
    -> devin acp -> Devin agent works the repo with real tools
    <- agent_message_chunk stream reassembled into {reply, activity}
    <- SpeechSynthesis speaks reply; tool titles logged as activity
```

Bridges are keyed by cwd (`_devin_bridges`), so one repo keeps one
conversation; a second repo spawns a second subprocess. Devin's own session
store holds the history - nothing Devin-side is persisted here.

Repository discovery is anchored at the installation directory (`APP_ROOT`), not
the caller's shell cwd. `/api/devin/workdirs` lists git repositories directly
under `SESSION_VOICE_REPOS_ROOT` (default: `APP_ROOT.parent`) plus `APP_ROOT`
itself. Queued instructions resolve `session` as a directory name in the same
root, falling back only to `OUTBOX_TARGET_CWD`; unresolved named targets fail
instead of writing to the wrong repository.

### Discuss a session (ElevenLabs)

```
pasted text -> Conversation.startSession(dynamicVariables:
             session_title, session_content)
mic <-> ElevenLabs convai websocket (agent prompt = AGENT_PROMPT in voice.py)
agent tool call -> clientTools.save_note        -> POST /api/notes
                -> clientTools.send_instruction -> POST /api/instructions
                                               -> outbox worker -> AcpBridge.prompt
```

The session text is injected as dynamic variables into the prompt template,
not sent as a chat message.

### Discuss a session (browser voice)

```
mic -> browser SpeechRecognition
    -> POST /api/llm/chat {system: companion prompt + session text}
    -> OpenRouter or Ollama, server picks from the brain select
    <- {reply} -> SpeechSynthesis
```

Credit-free substitute for the ElevenLabs path: same companion prompt shape,
turns proxied through the backend. The voice loop passes `tools:true`, so the
talk model gets a read-only tool set (list_files, read_file, search_files,
outbox_status) and hands any write or command to Devin via send_instruction.

### Transcribe (/transcribe)

```
mic or shared tab audio -> Scribe realtime   (token from /api/scribe-token)
                        or browser SpeechRecognition
                        or 8-second MediaRecorder chunks -> POST /api/transcribe
                                                           -> local faster-whisper
                        -> transcript view -> POST /api/transcripts
```

## Shared turn loop

`voiceLoop(opening, send)` in `web/app/session-voice-client.tsx` is the one loop behind both
browser-voice pipelines: speak reply -> listen -> `send(heard)` -> repeat.
The injected `send` is the only difference between them (`devinChat` vs.
`ask(brain)`). The ElevenLabs pipeline does not use it - the SDK manages its
own turns over the websocket.

## State ownership

| State                  | Home                     | Written by                                                  |
| ---------------------- | ------------------------ | ----------------------------------------------------------- |
| Session library        | `data/sessions.json`     | `/api/sessions` POST/DELETE                                 |
| Provisioned agent id   | `data/agent.json`        | `ensure_agent()` (versioned config)                         |
| Instruction queue      | `data/outbox.json`       | `/api/instructions`, outbox worker, `/api/outbox/{id}/send` |
| Spoken artifacts       | `transcripts/`, `notes/` | `/api/transcripts`, `/api/notes`                            |
| Devin conversation     | Devin's own store        | `devin acp` (outside this repo)                             |
| Brain/provider choice  | browser localStorage     | UI select                                                   |
| Transcript file handle | `convPath` in page JS    | `saveConversation()`                                        |

## Transcript file lifecycle

`saveConversation()` POSTs the whole page log plus `convPath`. The backend
overwrites `convPath` when it is a real file under `transcripts/`, else it
creates a new timestamped file and returns its path. Net effect: one
conversation keeps one file; `convPath` resets on conversation start so the
next conversation gets a fresh one. The guard (basename only, `.md`, must
exist) keeps the path parameter from becoming an arbitrary file write.

## Degradation boundaries

Failures stay inside their pipeline:

- ElevenLabs quota or outage: Discuss path stops; Talk to Devin and browser
  voice are unaffected because they use different credentials entirely.
- `devin acp` exit: `bridge.alive` flips, `/api/devin/chat` starts failing
  400, and the next `/api/devin/session` respawns the bridge.
- Ollama down: only that provider entry reports unavailable; OpenRouter
  entries still serve.
