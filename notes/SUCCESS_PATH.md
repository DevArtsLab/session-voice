# Success Path: ElevenLabs Voice Sessions App

Telegraphic log of the working sequence, start to finish. Failed attempts omitted.

## Onboarding

- `npx -y @elevenlabs/cli@latest onboard init` -> returns JSON, follow `instruction` + `run` fields
- `onboard connect --env-path .env.local` -> browser authorize, key written to `.env.local`
- `onboard check --answered --env-path .env.local` -> verifies key, prints next-step JSON
- Rules honored: never print env file, never put key in code, SDK reads `ELEVENLABS_API_KEY`

## Stack

- Backend: Python + FastAPI (`app.py`), uvicorn
- Frontend: static HTML + `@elevenlabs/client` via esm.sh CDN, no bundler
- Key loading: `python-dotenv` + `.env.local`
- Sessions store: `data/sessions.json` (gitignored)
- Agent id cache: `data/agent.json` (gitignored)

## Working code path

1. `truststore.inject_into_ssl()` first: fixes corp SSL interception (self-signed chain)
2. `load_dotenv(".env.local")` BEFORE `from elevenlabs import ElevenLabs`: SDK reads the key as a default arg evaluated at import time
3. `client.conversational_ai.agents.create(...)`: name, `conversation_config.agent` (first_message, language, prompt{prompt, llm, temperature}), `tts.voice_id`
4. Agent prompt uses `{{session_title}}` / `{{session_content}}` dynamic variables
5. Browser: `Conversation.startSession({ agentId, dynamicVariables, clientTools, onMessage, onUserTranscript })`
6. Serve: `uvicorn app:app --port 8000`, kill stale port first: `lsof -ti:8000 | xargs kill`

## API notes

- `built_in_tools` entries require `name` + `params`; omit unless needed
- Client tool params need a value source per property: add `"description"` so the LLM fills it
- Update an existing agent: `agents.update(agent_id=..., conversation_config=...)` sends full config
- Client tools run in browser via `clientTools: { name: async (params) => result }` in `startSession`
- Agent public by default -> browser can start session with agentId alone
- Talk/edit links: `https://elevenlabs.io/app/talk-to?agent_id=<id>` / `https://elevenlabs.io/app/agents/agents/<id>`

## Speech-to-text (transcribe.html)

- Mint token server-side: `client.tokens.single_use.create("realtime_scribe")` -> `token.token`, 15-min expiry
- Browser: `Scribe.connect` from `@elevenlabs/client` esm, `commitStrategy: CommitStrategy.VAD`
- Audio: getDisplayMedia or getUserMedia -> AudioContext -> ScriptProcessor -> downsample to 16k Int16 -> base64 -> `connection.sendAudio`
- macOS system audio: only via tab/window share in browser; native apps need virtual audio device (BlackHole)

## Git hygiene

- `.gitignore`: `/.env.local`, `data/`, `node_modules/`, `__pycache__/`, `*.pyc`, `.venv/`
- Check staged-vs-ignored: `git ls-files -ci --exclude-standard` (must be empty)
