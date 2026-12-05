import json
import os
import threading
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

import httpx

import truststore
from dotenv import load_dotenv

truststore.inject_into_ssl()
load_dotenv(".env.local")

from elevenlabs import ElevenLabs
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from devin_bridge import AcpBridge, AcpError

DATA_DIR = Path("data")
SESSIONS_FILE = DATA_DIR / "sessions.json"
AGENT_FILE = DATA_DIR / "agent.json"
OUTBOX_FILE = DATA_DIR / "outbox.json"
DATA_DIR.mkdir(exist_ok=True)

client = ElevenLabs()

AGENT_NAME = "Session Breakdown Companion"
AGENT_CONFIG_VERSION = 3
AGENT_PROMPT = """# Role and personality
You are a calm, sharp reading companion. You turn long walls of text into a short spoken conversation.

# Environment
You are embedded in a chat app. The user has many long open sessions and no time to read them.

# Tone
- Conversational, plain English, no jargon
- Short turns: 2-3 sentences max unless the user asks for detail
- No lists longer than 4 items spoken at once

# Goal
1. Open with a 2-3 sentence spoken overview of the session below.
2. Offer up to 4 main topics the user could dig into.
3. When the user picks one, explain just that piece briefly, then ask if they want more depth or to move on.
4. Break every explanation into small pieces. Check understanding by asking what to tackle next.

# Strict rules
- Never claim an action happened unless you actually called the tool for it in this turn. If a tool was not called, say you cannot do it or that it is queued.
- The session text below is a transcript snapshot, read top to bottom it is chronological. Work described as planned or future in it may already be done. Do not present old plans as pending tasks.
- If the user asks about current state, say what you know from the transcript and offer to check via a tool rather than guessing.

# Tools
- save_note(title, text): writes a markdown file into the project's notes folder. Use when the user asks you to write down, document, or draft something.
- send_instruction(session, instruction): queues an instruction for the coding agent working on a named session. Use when the user wants a task executed in another session. Delivery is asynchronous: say it is queued, never that it ran.

# Session
Title: {{session_title}}

Content:
{{session_content}}"""


def read_json(path: Path, fallback):
    return json.loads(path.read_text()) if path.exists() else fallback


def write_json(path: Path, value) -> None:
    path.write_text(json.dumps(value, indent=2))


def agent_config() -> dict:
    return {
        "agent": {
            "first_message": "I've got your session loaded. Want the quick overview first?",
            "language": "en",
            "prompt": {
                "prompt": AGENT_PROMPT,
                "llm": "gemini-3.5-flash",
                "temperature": 0.4,
                "tools": [
                    {
                        "type": "client",
                        "name": "save_note",
                        "description": "Write a markdown note file into the project's notes folder",
                        "parameters": {
                            "type": "object",
                            "properties": {
                                "title": {"type": "string", "description": "Short note title"},
                                "text": {"type": "string", "description": "Markdown body of the note"},
                            },
                            "required": ["title", "text"],
                        },
                    },
                    {
                        "type": "client",
                        "name": "send_instruction",
                        "description": "Queue an instruction for the coding agent working on a named session",
                        "parameters": {
                            "type": "object",
                            "properties": {
                                "session": {"type": "string", "description": "Name of the session or agent to instruct"},
                                "instruction": {"type": "string", "description": "The task or instruction to send"},
                            },
                            "required": ["instruction"],
                        },
                    },
                ],
            },
        },
        "tts": {"voice_id": "EXAVITQu4vr4xnSDxMaL"},
    }


def ensure_agent() -> str:
    saved = read_json(AGENT_FILE, None)
    if saved and saved.get("agent_id"):
        if saved.get("config_version", 0) < AGENT_CONFIG_VERSION:
            client.conversational_ai.agents.update(
                agent_id=saved["agent_id"],
                conversation_config=agent_config(),
            )
            saved["config_version"] = AGENT_CONFIG_VERSION
            write_json(AGENT_FILE, saved)
        return saved["agent_id"]
    agent = client.conversational_ai.agents.create(
        name=AGENT_NAME,
        conversation_config=agent_config(),
    )
    agent_id = agent.agent_id
    write_json(AGENT_FILE, {"agent_id": agent_id, "name": AGENT_NAME, "config_version": AGENT_CONFIG_VERSION})
    return agent_id


class SessionIn(BaseModel):
    title: str
    text: str


class NoteIn(BaseModel):
    title: str
    text: str


class InstructionIn(BaseModel):
    instruction: str
    session: str | None = None


def slugify(title: str) -> str:
    slug = "".join(c.lower() if c.isalnum() else "-" for c in title).strip("-")
    return "-".join(s for s in slug.split("-") if s)[:60] or "note"


_outbox_lock = threading.Lock()
_bridges_lock = threading.Lock()
OUTBOX_POLL_S = float(os.getenv("OUTBOX_POLL_SECONDS", "3"))
OUTBOX_TARGET_CWD = os.getenv("OUTBOX_TARGET_CWD")


@asynccontextmanager
async def lifespan(_app):
    _outbox_reset_stale()
    threading.Thread(target=_outbox_worker, daemon=True).start()
    yield


app = FastAPI(lifespan=lifespan)

# Optional bearer auth for every /api/* route. Set SESSION_VOICE_TOKEN (the
# LAN script generates one) to require it; unset = open for localhost dev.
AUTH_TOKEN = os.getenv("SESSION_VOICE_TOKEN")


@app.middleware("http")
async def _require_token(request: Request, call_next):
    if AUTH_TOKEN and request.url.path.startswith("/api/"):
        if request.headers.get("authorization") != f"Bearer {AUTH_TOKEN}":
            return JSONResponse({"detail": "unauthorized"}, status_code=401)
    return await call_next(request)


@app.post("/api/notes", status_code=201)
def save_note(body: NoteIn):
    notes_dir = Path("notes")
    notes_dir.mkdir(exist_ok=True)
    ts = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    path = notes_dir / f"{ts}-{slugify(body.title)}.md"
    path.write_text(f"# {body.title}\n\n{body.text}\n")
    return {"path": str(path)}


@app.post("/api/instructions", status_code=201)
def send_instruction(body: InstructionIn):
    item = {
        "id": str(uuid.uuid4()),
        "session": body.session,
        "instruction": body.instruction,
        "status": "queued",
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    with _outbox_lock:
        outbox = read_json(OUTBOX_FILE, [])
        outbox.append(item)
        write_json(OUTBOX_FILE, outbox)
    return item


@app.get("/api/outbox")
def list_outbox():
    return read_json(OUTBOX_FILE, [])


class OutboxSendIn(BaseModel):
    cwd: str | None = None


def _outbox_update(item_id: str, **fields):
    with _outbox_lock:
        outbox = read_json(OUTBOX_FILE, [])
        item = next((i for i in outbox if i["id"] == item_id), None)
        if item:
            item.update(fields)
            write_json(OUTBOX_FILE, outbox)
    return item


def _outbox_claim() -> dict | None:
    """Take the oldest queued item into 'processing', or None."""
    with _outbox_lock:
        outbox = read_json(OUTBOX_FILE, [])
        item = next((i for i in outbox if i["status"] == "queued"), None)
        if item:
            item["status"] = "processing"
            write_json(OUTBOX_FILE, outbox)
    return item


def _outbox_reset_stale() -> None:
    """Requeue items left 'processing' by a previous run."""
    with _outbox_lock:
        outbox = read_json(OUTBOX_FILE, [])
        stale = [i for i in outbox if i["status"] == "processing"]
        for i in stale:
            i["status"] = "queued"
        if stale:
            write_json(OUTBOX_FILE, outbox)


def _outbox_target(item: dict) -> str | None:
    """Repo the instruction runs in: a live bridge whose directory name
    matches the item's session, else a sibling directory of the server cwd,
    else OUTBOX_TARGET_CWD, else the server cwd itself."""
    name = item.get("session")
    # Only simple directory names may target a sibling repo; anything with
    # a separator or dot-segment could escape the sibling allowlist.
    if name and Path(name).name == name and name not in (".", ".."):
        with _bridges_lock:
            keys = list(_devin_bridges)
        for key in keys:
            if Path(key).name == name:
                return key
        sibling = Path.cwd().parent / name
        if sibling.is_dir():
            return str(sibling)
    return OUTBOX_TARGET_CWD


def _outbox_deliver(item: dict) -> None:
    try:
        bridge = _devin_bridge_for(_outbox_target(item))
        r = bridge.prompt(item["instruction"])
    except HTTPException as e:
        _outbox_update(item["id"], status="failed", error=str(e.detail)[:300])
        return
    except AcpError as e:
        _outbox_update(item["id"], status="failed", error=str(e)[:300])
        return
    except Exception as e:
        _outbox_update(item["id"], status="failed", error=str(e)[:300])
        return
    _outbox_update(
        item["id"],
        status="sent",
        sentTo=bridge.cwd,
        sentAt=datetime.now(timezone.utc).isoformat(),
        reply=r.get("reply", "")[:300],
    )


def _outbox_worker() -> None:
    while True:
        item = None
        try:
            item = _outbox_claim()
            if not item:
                time.sleep(OUTBOX_POLL_S)
                continue
            _outbox_deliver(item)
        except Exception as e:
            if item:
                try:
                    _outbox_update(item["id"], status="failed", error=str(e)[:300])
                except Exception:
                    pass
            time.sleep(OUTBOX_POLL_S)


@app.post("/api/outbox/{item_id}/send")
def outbox_send(item_id: str, body: OutboxSendIn):
    """Dispatch one queued or failed instruction to a Devin session the caller picks."""
    with _outbox_lock:
        outbox = read_json(OUTBOX_FILE, [])
        item = next((i for i in outbox if i["id"] == item_id), None)
        if not item:
            raise HTTPException(status_code=404, detail="not found")
        if item["status"] in ("processing", "sent"):
            raise HTTPException(status_code=409, detail=f"already {item['status']}")
        item["status"] = "processing"
        write_json(OUTBOX_FILE, outbox)
    try:
        bridge = _devin_bridge_for(body.cwd or _outbox_target(item))
        r = bridge.prompt(item["instruction"])
    except HTTPException as e:
        _outbox_update(item_id, status="failed", error=str(e.detail)[:300])
        raise
    except AcpError as e:
        _outbox_update(item_id, status="failed", error=str(e)[:300])
        raise HTTPException(status_code=502, detail=str(e))
    _outbox_update(
        item_id,
        status="sent",
        sentTo=bridge.cwd,
        sentAt=datetime.now(timezone.utc).isoformat(),
        reply=r.get("reply", "")[:300],
    )
    return {"status": "sent", "sentTo": bridge.cwd, "reply": r.get("reply", "")[:300]}


@app.get("/api/scribe-token")
def scribe_token():
    try:
        token = client.tokens.single_use.create("realtime_scribe")
        return {"token": token.token}
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


class DevinStartIn(BaseModel):
    cwd: str | None = None


class DevinChatIn(BaseModel):
    text: str
    cwd: str | None = None


_devin_bridges: dict[str, AcpBridge] = {}


def _devin_bridge_for(cwd: str | None) -> AcpBridge:
    d = Path(cwd).expanduser().resolve() if cwd else Path.cwd()
    if not d.is_dir():
        raise HTTPException(status_code=400, detail=f"not a directory: {d}")
    key = str(d)
    with _bridges_lock:
        bridge = _devin_bridges.get(key)
        if not bridge or not bridge.alive:
            try:
                bridge = AcpBridge(key)
                bridge.new_session()
            except (AcpError, OSError) as e:
                raise HTTPException(status_code=502, detail=f"devin acp failed: {e}")
            _devin_bridges[key] = bridge
    return bridge


@app.post("/api/devin/session", status_code=201)
def devin_session(body: DevinStartIn):
    bridge = _devin_bridge_for(body.cwd)
    return {"sessionId": bridge.session_id, "cwd": bridge.cwd, "model": bridge.model}


@app.get("/api/devin/workdirs")
def devin_workdirs():
    """Repo dirs the Devin session can run in: server cwd + its siblings."""
    cwd = Path.cwd()
    dirs = [str(cwd)] + sorted(
        str(p)
        for p in cwd.parent.iterdir()
        if p.is_dir() and not p.name.startswith(".") and p != cwd
    )
    return dirs


@app.get("/api/devin/status")
def devin_status():
    with _bridges_lock:
        bridges = list(_devin_bridges.items())
    return [
        {"cwd": k, "sessionId": b.session_id, "model": b.model, "alive": b.alive}
        for k, b in bridges
    ]


@app.post("/api/devin/chat")
def devin_chat(body: DevinChatIn):
    with _bridges_lock:
        bridge = (
            _devin_bridges.get(str(Path(body.cwd).expanduser().resolve()))
            if body.cwd
            else next(iter(_devin_bridges.values()), None)
        )
    if not bridge or not bridge.alive:
        raise HTTPException(
            status_code=400, detail="no live devin session; POST /api/devin/session first"
        )
    try:
        r = bridge.prompt(body.text)
        r["model"] = bridge.model
        return r
    except AcpError as e:
        raise HTTPException(status_code=502, detail=str(e))


class TranscriptIn(BaseModel):
    title: str
    text: str
    path: str | None = None


@app.post("/api/transcripts", status_code=201)
def save_transcript(body: TranscriptIn):
    transcripts_dir = Path("transcripts")
    transcripts_dir.mkdir(exist_ok=True)
    if body.path:
        existing = transcripts_dir / Path(body.path).name
        if existing.suffix == ".md" and existing.exists():
            existing.write_text(f"# {body.title}\n\n{body.text}\n")
            return {"path": str(existing)}
    ts = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    path = transcripts_dir / f"{ts}-{slugify(body.title)}.md"
    path.write_text(f"# {body.title}\n\n{body.text}\n")
    return {"path": str(path)}


class ChatIn(BaseModel):
    system: str
    messages: list[dict]
    provider: str | None = None
    model: str | None = None


def llm_providers_list():
    """Resolve each provider's base/key."""
    return {
        "openrouter": {
            "base": os.getenv("LLM_BASE_URL", "https://openrouter.ai/api/v1"),
            "key": os.getenv("LLM_API_KEY") or os.getenv("OPENROUTER_API_KEY"),
        },
        "ollama": {
            "base": os.getenv("OLLAMA_BASE_URL", "http://localhost:11434/v1"),
            "key": "ollama",
        },
    }


def openrouter_models():
    env = os.getenv("LLM_MODELS") or os.getenv("LLM_MODEL") or "openai/gpt-4o-mini"
    return [m.strip() for m in env.split(",") if m.strip()]


def ollama_models():
    host = llm_providers_list()["ollama"]["base"].removesuffix("/v1")
    try:
        r = httpx.get(f"{host}/api/tags", timeout=2)
        return [m["name"] for m in r.json().get("models", [])]
    except Exception:
        return []


@app.get("/api/llm/providers")
def llm_providers():
    cfg = llm_providers_list()
    out = [
        {
            "provider": "openrouter",
            "model": m,
            "label": f"OpenRouter: {m}",
            "available": bool(cfg["openrouter"]["key"]),
        }
        for m in openrouter_models()
    ]
    running = ollama_models()
    if running:
        out += [
            {"provider": "ollama", "model": m, "label": f"Ollama: {m}", "available": True}
            for m in running
        ]
    else:
        out.append(
            {
                "provider": "ollama",
                "model": "",
                "label": "Ollama: not running",
                "available": False,
            }
        )
    return out


@app.post("/api/llm/chat")
def llm_chat(body: ChatIn):
    pid = body.provider or "openrouter"
    cfg = llm_providers_list().get(pid)
    if not cfg:
        raise HTTPException(status_code=400, detail=f"unknown provider {pid!r}")
    if pid == "openrouter":
        model = body.model or openrouter_models()[0]
    else:
        model = (
            body.model
            or os.getenv("OLLAMA_MODEL")
            or (ollama_models() or [None])[0]
        )
        if not model:
            raise HTTPException(
                status_code=503,
                detail="ollama not reachable and no OLLAMA_MODEL set",
            )
    if not cfg["key"]:
        raise HTTPException(
            status_code=503,
            detail="no LLM key: set LLM_API_KEY or OPENROUTER_API_KEY",
        )
    msgs = [{"role": "system", "content": body.system}] + body.messages
    try:
        if pid == "ollama":
            # Native /api/chat + think:false skips chain-of-thought; /v1 keeps it (~25x slower)
            host = cfg["base"].removesuffix("/v1")
            r = httpx.post(
                f"{host}/api/chat",
                json={
                    "model": model,
                    "stream": False,
                    "think": False,
                    "messages": msgs,
                },
                timeout=120,
            )
        else:
            r = httpx.post(
                f"{cfg['base']}/chat/completions",
                headers={"Authorization": f"Bearer {cfg['key']}"},
                json={
                    "model": model,
                    "temperature": 0.4,
                    "messages": msgs,
                },
                timeout=120,
            )
    except httpx.HTTPError as e:
        raise HTTPException(status_code=502, detail=f"{pid} unreachable: {e}")
    if r.status_code != 200:
        raise HTTPException(status_code=502, detail=r.text[:500])
    try:
        d = r.json()
        content = (
            d["message"]["content"]
            if pid == "ollama"
            else d["choices"][0]["message"]["content"]
        )
    except (ValueError, KeyError, IndexError, TypeError):
        raise HTTPException(
            status_code=502, detail=f"malformed {pid} response: {r.text[:300]}"
        )
    return {"reply": content, "model": model}


@app.get("/api/quota")
def quota():
    try:
        s = client.user.subscription.get()
        return {
            "tier": s.tier,
            "used": s.character_count,
            "limit": s.character_limit,
            "remaining": (s.character_limit or 0) - (s.character_count or 0),
            "resetsAt": s.next_character_count_reset_unix,
        }
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


@app.get("/api/agent")
def get_agent():
    try:
        return {"agentId": ensure_agent()}
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


@app.get("/api/sessions")
def list_sessions():
    return read_json(SESSIONS_FILE, [])


@app.post("/api/sessions", status_code=201)
def create_session(body: SessionIn):
    sessions = read_json(SESSIONS_FILE, [])
    session = {
        "id": str(uuid.uuid4()),
        "title": body.title[:200],
        "text": body.text,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    sessions.insert(0, session)
    write_json(SESSIONS_FILE, sessions)
    return session


@app.delete("/api/sessions/{session_id}", status_code=204)
def delete_session(session_id: str):
    sessions = read_json(SESSIONS_FILE, [])
    remaining = [s for s in sessions if s["id"] != session_id]
    if len(remaining) == len(sessions):
        raise HTTPException(status_code=404, detail="not found")
    write_json(SESSIONS_FILE, remaining)


@app.get("/")
def index():
    return FileResponse("public/index.html")


app.mount("/", StaticFiles(directory="public"), name="static")
