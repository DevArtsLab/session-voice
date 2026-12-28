# Architecture

- How the moving parts connect: what talks to what, which traffic flows through the backend versus around it, and who owns which state.
- Setup, env vars, and page descriptions live in `README.md`.
- Operational gotchas live in `AGENTS.md`.
- The route contract is generated from `core/models.py` and the domain routers; this file does not repeat it.

Animated SVG versions of each diagram below live in `diagrams/` (dark-mode aware, reduced-motion safe); regenerate with `python3 scripts/gen-arch-diagrams.py`:

- [topology](diagrams/topology.svg)
- [talk to Devin](diagrams/talk-to-devin.svg)
- [discuss a session: ElevenLabs](diagrams/discuss-elevenlabs.svg)
- [discuss a session: browser voice](diagrams/browser-voice.svg)
- [transcribe paths](diagrams/transcribe.svg)
- [outbox lifecycle](diagrams/outbox.svg)
- [state ownership](diagrams/state-ownership.svg)
- [access boundary](diagrams/access-boundary.svg)

## Topology

- One uvicorn process (`app.py`) is the whole backend.
- It has exactly one kind of child: `devin acp` subprocesses.
- It has one daemon thread: the outbox worker.
- It has three kinds of upstream peers.

```
                      +--------------------------------------------+
                      | uvicorn - app.py (single process)          |
                      | serves backend routes only                 |
                      +----+---------------+-----------+-----------+
        JSON-RPC stdio|               | HTTP      | HTTP
                      v               v           v
              devin acp           OpenRouter   Ollama (local)
              1 subprocess per    chat          native chat
              repo cwd            completions   API

browser <---websocket---> ElevenLabs ConvAI   (Discuss path)
browser <---websocket---> ElevenLabs Scribe   (transcribe path)
```

Two integration styles, and the difference matters:

- **Through the backend**: Devin turns, LLM brain calls, all state CRUD.
  - Browser -> FastAPI -> service.
  - Credentials stay server-side.
- **Around the backend**: ElevenLabs audio.
  - The browser opens a websocket straight to ElevenLabs.
  - `app.py` is only a provisioning sidecar: it mints the agent id, the single-use Scribe token, quota info, and the route handlers the agent's client tools call back into.

Consequences:

- Killing the backend never drops an in-flight ElevenLabs conversation's audio.
- Killing the backend kills every Devin bridge, since `devin acp` is its child process.

## Pipelines

### Talk to Devin

```
mic -> browser SpeechRecognition
    -> backend Devin chat route {text, cwd}
    -> AcpBridge.prompt() -> session/prompt on stdio
    -> devin acp -> Devin agent works the repo with real tools
    <- agent_message_chunk stream reassembled into {reply, activity}
    <- SpeechSynthesis speaks reply; tool titles logged as activity
```

- Bridges are keyed by cwd (`_devin_bridges`): one repo keeps one conversation.
- A second repo spawns a second subprocess.
- Devin's own session store holds the history; nothing Devin-side is persisted here.

Repository discovery:

- Discovery is anchored at the installation directory (`APP_ROOT`), not the caller's shell cwd.
- The workdirs route lists this checkout, git checkouts under `SESSION_VOICE_REPOS_ROOT` (default: `APP_ROOT.parent`), saved session folders, and picks stored in `data/devin-workdirs.json`.
- `GET /api/devin/dirs` lists child directories for the picker; `POST /api/devin/workdirs` registers a chosen folder.
- Queued instructions resolve `session` as a directory name in the same root, falling back only to `OUTBOX_TARGET_CWD`.
- Unresolved named targets fail instead of writing to the wrong repository.

### Discuss a session (ElevenLabs)

```
pasted text -> Conversation.startSession(dynamicVariables:
             session_title, session_content)
mic <-> ElevenLabs convai websocket (session text enters prompt as dynamic variables)
agent tool call -> clientTools.save_note        -> note route
                -> clientTools.send_instruction -> instruction route
                                               -> outbox worker -> AcpBridge.prompt
```

- The session text is injected as dynamic variables into the prompt template, not sent as a chat message.

### Discuss a session (browser voice)

```
mic -> browser SpeechRecognition
    -> backend reader chat route {system: repo companion or no-repo chat prompt + session text}
    -> OpenRouter or Ollama, server picks from the brain select
    <- {reply} -> SpeechSynthesis
```

- Substitute for the ElevenLabs path: same session-discussion shape, turns proxied through the backend.
- With a repo selected, the voice loop passes `tools:true`, so the talk model gets a read-only tool set (list_files, read_file, search_files, outbox_status).
- In no-repo mode the model gets the general chat prompt and no file tools.
- Any write or command goes to Devin via send_instruction.

### Transcribe (/transcribe)

```
mic or shared tab audio -> Scribe realtime   (single-use token route)
                        or browser SpeechRecognition
                        or 8-second MediaRecorder chunks -> local faster-whisper route
                        -> transcript view -> transcript save route
```

## Shared turn loop

- `voiceLoop(opening, send)` in `web/app/session-voice-client.tsx` is the one loop behind both browser-voice pipelines: speak reply -> listen -> `send(heard)` -> repeat.
- The injected `send` is the only difference between them (`devinChat` vs. `ask(brain)`).
- The ElevenLabs pipeline does not use it: the SDK manages its own turns over the websocket.

## State ownership

| State                  | Home                     | Written by                                    |
| ---------------------- | ------------------------ | --------------------------------------------- |
| Session library        | `data/sessions.json`     | session library routes                        |
| Provisioned agent id   | `data/agent.json`        | `ensure_agent()` (versioned config)           |
| Instruction queue      | `data/outbox.json`       | instruction routes and the outbox worker      |
| Spoken artifacts       | `transcripts/`, `notes/` | transcript and note routes                    |
| Devin conversation     | Devin's own store        | `devin acp` (outside this repo)               |
| Prompt templates       | `prompts.json`           | edited by hand, expanded by `core/prompts.py` |
| Brain/provider + voice | browser localStorage     | UI selects                                    |
| Transcript file handle | `convPath` in page JS    | `saveConversation()`                          |

## Transcript file lifecycle

- `saveConversation()` POSTs the whole page log plus `convPath`.
- The backend overwrites `convPath` when it is a real file under `transcripts/`, else it creates a new timestamped file and returns its path.
- Net effect: one conversation keeps one file.
- `convPath` resets on conversation start so the next conversation gets a fresh one.
- The guard (basename only, `.md`, must exist) keeps the path parameter from becoming an arbitrary file write.

## Degradation boundaries

Failures stay inside their pipeline:

- ElevenLabs quota or outage: Discuss path stops; Talk to Devin and browser voice are unaffected because they use different credentials entirely.
- `devin acp` exit: `bridge.alive` flips, the Devin chat route starts failing 400, and the next bridge setup respawns it.
- Ollama down: only that provider entry reports unavailable; OpenRouter entries still serve.
