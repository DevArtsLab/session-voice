import asyncio
import hmac
import importlib.util
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

import httpx
import jwt
import truststore
from dotenv import load_dotenv

truststore.inject_into_ssl()
APP_ROOT = Path(__file__).resolve().parent
load_dotenv(APP_ROOT / ".env.local")

from secretstore import resolve_into_environ

_from_keychain = resolve_into_environ(
    [
        "ELEVENLABS_API_KEY",
        "LLM_API_KEY",
        "OPENROUTER_API_KEY",
        "SESSION_VOICE_TOKEN",
        "TELEGRAM_BOT_TOKEN",
        "TELEGRAM_WEBHOOK_SECRET",
    ]
)
if _from_keychain:
    print(f"secrets resolved from keychain: {', '.join(_from_keychain)}")

from elevenlabs import ElevenLabs
from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from devin_bridge import AcpBridge, AcpError

DATA_DIR = APP_ROOT / "data"
SESSIONS_FILE = DATA_DIR / "sessions.json"
AGENT_FILE = DATA_DIR / "agent.json"
OUTBOX_FILE = DATA_DIR / "outbox.json"
DEVIN_SESSIONS_FILE = DATA_DIR / "devin-sessions.json"
DEVIN_CLI_DB = Path(
    os.getenv("DEVIN_SESSIONS_DB")
    or Path(os.getenv("DEVIN_SESSIONS_DIR", Path.home() / ".local/share/devin/cli")) / "sessions.db"
)
DATA_DIR.mkdir(exist_ok=True)

client = ElevenLabs()

AGENT_NAME = "Session Breakdown Companion"
AGENT_CONFIG_VERSION = 5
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
- send_instruction(session, instruction): queues an instruction for the coding agent working in a named repository directory. Use when the user wants a task executed in another repository. Delivery needs the user's approval in the app: say it is queued awaiting approval, never that it ran.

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
                        "description": "Queue an instruction for the coding agent working in a named repository directory",
                        "parameters": {
                            "type": "object",
                            "properties": {
                                "session": {
                                    "type": "string",
                                    "description": "Name of the target repository directory",
                                },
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


# Response models: the OpenAPI contract the web client generates from
# (web/lib/api.gen.ts via `pnpm gen:api` in web/).
class SessionOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    title: str
    text: str
    createdAt: str


class OutboxItem(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    session: str | None = None
    instruction: str
    status: str
    createdAt: str
    sentTo: str | None = None
    sentAt: str | None = None
    reply: str | None = None
    error: str | None = None


class PathOut(BaseModel):
    path: str


class OutboxSendOut(BaseModel):
    status: str
    sentTo: str
    reply: str


class TokenOut(BaseModel):
    token: str


class DevinSessionOut(BaseModel):
    sessionId: str
    cwd: str
    model: str | None = None
    resumed: bool


class WorkdirOut(BaseModel):
    path: str
    name: str
    repo: bool
    current: bool
    sessionId: str | None = None


class DevinStatusOut(BaseModel):
    cwd: str
    sessionId: str
    model: str | None = None
    alive: bool
    resumed: bool


class DevinConversationOut(BaseModel):
    sessionId: str
    title: str | None = None
    model: str | None = None
    cwd: str
    updatedAt: str


class DevinChatOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    reply: str
    model: str | None = None
    timing: dict | None = None


class ProviderOut(BaseModel):
    provider: str
    model: str
    label: str
    available: bool


class LlmChatOut(BaseModel):
    reply: str
    model: str
    actions: list[str] = []


class QuotaOut(BaseModel):
    tier: str | None = None
    used: int | None = None
    limit: int | None = None
    remaining: int
    resetsAt: int | None = None


class AgentOut(BaseModel):
    agentId: str


class StatusOut(BaseModel):
    status: str


class TranscribeSegmentOut(BaseModel):
    start: float
    end: float
    text: str


class TranscribeOut(BaseModel):
    text: str
    language: str | None = None
    duration: float | None = None
    segments: list[TranscribeSegmentOut]


class TranscribeProviderOut(BaseModel):
    provider: str
    label: str
    available: bool
    note: str | None = None


def slugify(title: str) -> str:
    slug = "".join(c.lower() if c.isalnum() else "-" for c in title).strip("-")
    return "-".join(s for s in slug.split("-") if s)[:60] or "note"


_outbox_lock = threading.Lock()
_bridges_lock = threading.Lock()
OUTBOX_POLL_S = float(os.getenv("OUTBOX_POLL_SECONDS", "3"))
OUTBOX_TARGET_CWD = os.getenv("OUTBOX_TARGET_CWD")


def _repos_root() -> Path:
    configured = os.getenv("SESSION_VOICE_REPOS_ROOT")
    return Path(configured).expanduser().resolve() if configured else APP_ROOT.parent


@asynccontextmanager
async def lifespan(_app):
    if AUTH_MODE == "local":
        print("WARNING: AUTH_MODE=local - /api/ endpoints accept loopback clients only.")
    elif AUTH_MODE == "token" and not AUTH_TOKEN:
        print("WARNING: SESSION_VOICE_TOKEN is unset; set it (see serve-lan.sh) before exposing this server.")
    _outbox_reset_stale()
    threading.Thread(target=_outbox_worker, daemon=True).start()
    yield
    with _bridges_lock:
        for bridge in _devin_bridges.values():
            bridge.close()
        _devin_bridges.clear()


app = FastAPI(lifespan=lifespan)

AUTH_TOKEN = os.getenv("SESSION_VOICE_TOKEN")
if AUTH_TOKEN and not re.fullmatch(r"[ -~]+", AUTH_TOKEN):
    raise RuntimeError("SESSION_VOICE_TOKEN must use printable ASCII characters")

CF_ACCESS_TEAM = os.getenv("CF_ACCESS_TEAM_DOMAIN")
CF_ACCESS_AUD = os.getenv("CF_ACCESS_AUD")

# Declared auth mode: access (Cloudflare Access JWT), token (bearer), or
# local (loopback only). Missing config hard-fails rather than downgrading.
AUTH_MODE = os.getenv("AUTH_MODE", "").strip().lower()
if not AUTH_MODE:
    AUTH_MODE = "access" if CF_ACCESS_TEAM and CF_ACCESS_AUD else ("token" if AUTH_TOKEN else "local")
if AUTH_MODE not in {"access", "token", "local"}:
    raise RuntimeError(f"unknown AUTH_MODE {AUTH_MODE!r}: expected access, token, or local")
if AUTH_MODE == "access" and not (CF_ACCESS_TEAM and CF_ACCESS_AUD):
    raise RuntimeError("AUTH_MODE=access requires CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD")
if AUTH_MODE == "token" and not AUTH_TOKEN:
    raise RuntimeError("AUTH_MODE=token requires SESSION_VOICE_TOKEN")
print(f"auth mode: {AUTH_MODE}")

_access_jwks = jwt.PyJWKClient(f"https://{CF_ACCESS_TEAM}/cdn-cgi/access/certs") if AUTH_MODE == "access" else None
_LOOPBACK = ("127.0.0.1", "::1", "localhost")
_AUTH_EXEMPT = {"/api/telegram/webhook"}  # exact match; enforces its own TELEGRAM_WEBHOOK_SECRET


def _cf_access_ok(token: str) -> bool:
    try:
        key = _access_jwks.get_signing_key_from_jwt(token)
    except jwt.PyJWKClientConnectionError as e:
        print(f"WARNING: cf-access certs fetch failed: {e}")
        return False
    except Exception:
        return False
    try:
        jwt.decode(
            token,
            key.key,
            algorithms=["RS256"],
            audience=CF_ACCESS_AUD,
            issuer=f"https://{CF_ACCESS_TEAM}",
            options={"require": ["exp"]},
        )
    except Exception:
        return False
    return True


def _auth_deny(request: Request, status: int, detail: str, reason: str) -> JSONResponse:
    client = request.client.host if request.client else "-"
    via_cf = "cf-connecting-ip" in request.headers
    print(f"auth deny: mode={AUTH_MODE} path={request.url.path} client={client} via_cf={via_cf} reason={reason}")
    return JSONResponse({"detail": detail}, status_code=status)


@app.middleware("http")
async def _require_token(request: Request, call_next):
    path = request.url.path
    if not path.startswith("/api/") or path in _AUTH_EXEMPT:
        return await call_next(request)
    client = request.client.host if request.client else ""
    # cloudflared dials from loopback, so tunnel traffic only shows via this header.
    via_cf = "cf-connecting-ip" in request.headers
    local = client in _LOOPBACK and not via_cf

    if AUTH_MODE == "local":
        if local:
            return await call_next(request)
        return _auth_deny(request, 403, "local mode: loopback clients only", "not-loopback")

    if AUTH_MODE == "token":
        auth = request.headers.get("authorization", "")
        if auth.startswith("Bearer ") and hmac.compare_digest(auth[7:], AUTH_TOKEN):
            return await call_next(request)
        return _auth_deny(request, 401, "unauthorized", "bad-bearer")

    # access: remote requests need a valid Access JWT that arrived via the
    # tunnel; loopback (local dev) stays open.
    if local:
        return await call_next(request)
    token = request.headers.get("cf-access-jwt-assertion")
    if token and via_cf and await asyncio.to_thread(_cf_access_ok, token):
        return await call_next(request)
    return _auth_deny(request, 401, "unauthorized", "no-valid-access-jwt")


@app.post("/api/notes", status_code=201, response_model=PathOut)
def save_note(body: NoteIn):
    notes_dir = Path("notes")
    notes_dir.mkdir(exist_ok=True)
    ts = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    path = notes_dir / f"{ts}-{slugify(body.title)}.md"
    path.write_text(f"# {body.title}\n\n{body.text}\n")
    return {"path": str(path)}


def _outbox_enqueue(session: str, instruction: str) -> dict:
    item = {
        "id": str(uuid.uuid4()),
        "session": session,
        "instruction": instruction,
        "status": "queued",
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    with _outbox_lock:
        outbox = read_json(OUTBOX_FILE, [])
        outbox.append(item)
        write_json(OUTBOX_FILE, outbox)
    return item


@app.post("/api/instructions", status_code=201, response_model=OutboxItem)
def send_instruction(body: InstructionIn):
    return _outbox_enqueue(body.session, body.instruction)


@app.get("/api/outbox", response_model=list[OutboxItem])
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
    with _outbox_lock:
        outbox = read_json(OUTBOX_FILE, [])
        item = next((i for i in outbox if i["status"] == "approved"), None)
        if item:
            item["status"] = "processing"
            write_json(OUTBOX_FILE, outbox)
    return item


def _outbox_reset_stale() -> None:
    with _outbox_lock:
        outbox = read_json(OUTBOX_FILE, [])
        stale = [i for i in outbox if i["status"] == "processing"]
        for i in stale:
            i["status"] = "approved"
        if stale:
            write_json(OUTBOX_FILE, outbox)


def _outbox_target(item: dict) -> str | None:
    name = item.get("session")
    if not name:
        return OUTBOX_TARGET_CWD
    if Path(name).name != name or name in (".", ".."):
        raise HTTPException(status_code=400, detail="session must be a repository directory name")
    with _bridges_lock:
        keys = list(_devin_bridges)
    for key in keys:
        if Path(key).name == name:
            return key
    sibling = _repos_root() / name
    if sibling.is_dir():
        return str(sibling.resolve())
    if OUTBOX_TARGET_CWD:
        return OUTBOX_TARGET_CWD
    raise HTTPException(status_code=404, detail=f"repository not found: {name}")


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
        reply=r.get("reply", "")[:2000],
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


@app.post("/api/outbox/{item_id}/send", response_model=OutboxSendOut)
def outbox_send(item_id: str, body: OutboxSendIn):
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
        reply=r.get("reply", "")[:2000],
    )
    return {"status": "sent", "sentTo": bridge.cwd, "reply": r.get("reply", "")[:2000]}


@app.post("/api/outbox/{item_id}/approve", response_model=OutboxItem)
def outbox_approve(item_id: str):
    with _outbox_lock:
        outbox = read_json(OUTBOX_FILE, [])
        item = next((i for i in outbox if i["id"] == item_id), None)
        if not item:
            raise HTTPException(status_code=404, detail="not found")
        if item["status"] in ("processing", "sent"):
            raise HTTPException(status_code=409, detail=f"already {item['status']}")
        item["status"] = "approved"
        write_json(OUTBOX_FILE, outbox)
    return item


@app.get("/api/scribe-token", response_model=TokenOut)
def scribe_token():
    try:
        token = client.tokens.single_use.create("realtime_scribe")
        return {"token": token.token}
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


# Local transcription via faster-whisper (SYSTRAN/faster-whisper). The model
# is lazy-loaded on first /api/transcribe call; WHISPER_MODEL picks the size.
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "base")
_whisper_model = None
_whisper_lock = threading.Lock()


def whisper_available() -> bool:
    return importlib.util.find_spec("faster_whisper") is not None


def _whisper():
    global _whisper_model
    with _whisper_lock:
        if _whisper_model is None:
            from faster_whisper import WhisperModel

            _whisper_model = WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8")
    return _whisper_model


@app.get("/api/transcribe/providers", response_model=list[TranscribeProviderOut])
def transcribe_providers():
    return [
        {
            "provider": "elevenlabs-scribe",
            "label": "ElevenLabs Scribe",
            "available": bool(os.getenv("ELEVENLABS_API_KEY")),
            "note": "realtime, cloud, voice credits",
        },
        {
            "provider": "faster-whisper",
            "label": f"Local Whisper ({WHISPER_MODEL})",
            "available": whisper_available(),
            "note": "runs on API host, free",
        },
        {
            "provider": "browser",
            "label": "Browser STT",
            "available": True,
            "note": "browser-provided, Chrome/Edge only",
        },
    ]


def _transcribe_bytes(data: bytes, suffix: str) -> dict:
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(data)
        path = tmp.name
    try:
        return _transcribe_file(path)
    finally:
        Path(path).unlink(missing_ok=True)


def _transcribe_file(path: str) -> dict:
    segments, info = _whisper().transcribe(path, vad_filter=True)
    segs = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text} for s in segments]
    return {
        "text": " ".join(s["text"].strip() for s in segs).strip(),
        "language": getattr(info, "language", None),
        "duration": getattr(info, "duration", None),
        "segments": segs,
    }


@app.post("/api/transcribe", response_model=TranscribeOut)
async def transcribe(file: UploadFile = File(...)):
    if not whisper_available():
        raise HTTPException(
            status_code=503,
            detail="faster-whisper not installed: pip install faster-whisper",
        )
    suffix = Path(file.filename or "audio.webm").suffix or ".webm"
    data = await file.read()
    return await asyncio.to_thread(_transcribe_bytes, data, suffix)


class DevinStartIn(BaseModel):
    cwd: str | None = None


class DevinLoadIn(BaseModel):
    sessionId: str
    cwd: str | None = None


class DevinChatIn(BaseModel):
    text: str
    cwd: str | None = None


_devin_bridges: dict[str, AcpBridge] = {}


def _devin_remember(bridge: AcpBridge) -> None:
    sessions = read_json(DEVIN_SESSIONS_FILE, {})
    sessions[bridge.cwd] = {
        "sessionId": bridge.session_id,
        "updatedAt": datetime.now(timezone.utc).isoformat(),
    }
    write_json(DEVIN_SESSIONS_FILE, sessions)


def _devin_forget(cwd: str) -> None:
    sessions = read_json(DEVIN_SESSIONS_FILE, {})
    if sessions.pop(cwd, None) is not None:
        write_json(DEVIN_SESSIONS_FILE, sessions)


def _devin_saved_id(cwd: str) -> str | None:
    entry = read_json(DEVIN_SESSIONS_FILE, {}).get(cwd)
    return entry.get("sessionId") if entry else None


def _devin_bridge_for(cwd: str | None) -> AcpBridge:
    d = Path(cwd).expanduser().resolve() if cwd else APP_ROOT
    if not d.is_dir():
        raise HTTPException(status_code=400, detail=f"not a directory: {d}")
    key = str(d)
    with _bridges_lock:
        bridge = _devin_bridges.get(key)
        if not bridge or not bridge.alive:
            try:
                bridge = AcpBridge(key)
                saved_id = _devin_saved_id(key)
                resumed = False
                if saved_id:
                    try:
                        bridge.load_session(saved_id)
                        resumed = True
                    except AcpError:
                        _devin_forget(key)
                if not resumed:
                    bridge.new_session()
                bridge.resumed = resumed
                _devin_remember(bridge)
            except (AcpError, OSError) as e:
                raise HTTPException(status_code=502, detail=f"devin acp failed: {e}")
            _devin_bridges[key] = bridge
    return bridge


@app.post("/api/devin/session", status_code=201, response_model=DevinSessionOut)
def devin_session(body: DevinStartIn):
    bridge = _devin_bridge_for(body.cwd)
    return {
        "sessionId": bridge.session_id,
        "cwd": bridge.cwd,
        "model": bridge.model,
        "resumed": getattr(bridge, "resumed", False),
    }


@app.get("/api/devin/workdirs", response_model=list[WorkdirOut])
def devin_workdirs():
    cwd = APP_ROOT
    root = _repos_root()
    saved = read_json(DEVIN_SESSIONS_FILE, {})
    candidates = {cwd, root.resolve()}
    try:
        if root.is_dir():
            candidates.update(p.resolve() for p in root.iterdir() if p.is_dir() and not p.name.startswith("."))
    except OSError:
        pass
    dirs = []
    for p in candidates:
        is_repo = (p / ".git").exists()
        entry = saved.get(str(p))
        if p != cwd and not is_repo and not entry:
            continue
        dirs.append(
            {
                "path": str(p),
                "name": p.name,
                "repo": is_repo,
                "current": p == cwd,
                "sessionId": entry["sessionId"] if entry else None,
            }
        )
    dirs.sort(key=lambda d: (d["name"].casefold(), d["name"]))
    return dirs


def _devin_db_query(sql: str, params: tuple = ()) -> list:
    if not DEVIN_CLI_DB.exists():
        return []
    try:
        con = sqlite3.connect(f"file:{DEVIN_CLI_DB}?mode=ro", uri=True)
        try:
            return con.execute(sql, params).fetchall()
        finally:
            con.close()
    except sqlite3.Error as e:
        raise HTTPException(status_code=502, detail=f"devin sessions db: {e}")


def _devin_session_row(session_id: str) -> tuple | None:
    rows = _devin_db_query("SELECT working_directory FROM sessions WHERE id = ?", (session_id,))
    return rows[0] if rows else None


def _same_dir(a: str, b: str) -> bool:
    try:
        return Path(a).expanduser().resolve() == Path(b).expanduser().resolve()
    except OSError:
        return a == b


@app.get("/api/devin/sessions", response_model=list[DevinConversationOut])
def devin_sessions(cwd: str | None = None, limit: int = 50):
    limit = max(1, min(limit, 200))
    rows = _devin_db_query(
        "SELECT id, title, model, working_directory, last_activity_at"
        " FROM sessions WHERE hidden = 0"
        " ORDER BY last_activity_at DESC LIMIT ?",
        (limit * 4 if cwd else limit,),
    )
    out = []
    for sid, title, model, wd, ts in rows:
        if cwd and not _same_dir(wd, cwd):
            continue
        if ts and ts > 1e11:
            ts = ts / 1000
        out.append(
            {
                "sessionId": sid,
                "title": title,
                "model": model,
                "cwd": wd,
                "updatedAt": datetime.fromtimestamp(ts or 0, timezone.utc).isoformat(),
            }
        )
        if len(out) >= limit:
            break
    return out


@app.post("/api/devin/session/load", response_model=DevinSessionOut)
def devin_session_load(body: DevinLoadIn):
    row = _devin_session_row(body.sessionId)
    base = (row[0] if row else None) or body.cwd
    d = Path(base).expanduser().resolve() if base else APP_ROOT
    if not d.is_dir():
        raise HTTPException(status_code=400, detail=f"not a directory: {d}")
    key = str(d)
    with _bridges_lock:
        bridge = _devin_bridges.get(key)
        if bridge and bridge.alive and bridge.session_id == body.sessionId:
            return {
                "sessionId": bridge.session_id,
                "cwd": bridge.cwd,
                "model": bridge.model,
                "resumed": True,
            }
        try:
            if bridge and bridge.alive:
                try:
                    bridge.load_session(body.sessionId)
                except AcpError:
                    bridge.close()
                    _devin_bridges.pop(key, None)
                    bridge = None
            if not bridge:
                bridge = AcpBridge(key)
                bridge.load_session(body.sessionId)
                _devin_bridges[key] = bridge
            bridge.resumed = True
            _devin_remember(bridge)
        except (AcpError, OSError) as e:
            raise HTTPException(status_code=502, detail=f"devin acp load failed: {e}")
    return {
        "sessionId": bridge.session_id,
        "cwd": bridge.cwd,
        "model": bridge.model,
        "resumed": True,
    }


@app.post("/api/devin/session/new", status_code=201, response_model=DevinSessionOut)
def devin_session_new(body: DevinStartIn):
    d = Path(body.cwd).expanduser().resolve() if body.cwd else APP_ROOT
    if not d.is_dir():
        raise HTTPException(status_code=400, detail=f"not a directory: {d}")
    key = str(d)
    with _bridges_lock:
        bridge = _devin_bridges.get(key)
        try:
            if not bridge or not bridge.alive:
                bridge = AcpBridge(key)
                _devin_bridges[key] = bridge
            bridge.new_session()
            bridge.resumed = False
            _devin_remember(bridge)
        except (AcpError, OSError) as e:
            raise HTTPException(status_code=502, detail=f"devin acp failed: {e}")
    return {
        "sessionId": bridge.session_id,
        "cwd": bridge.cwd,
        "model": bridge.model,
        "resumed": False,
    }


@app.get("/api/devin/status", response_model=list[DevinStatusOut])
def devin_status():
    with _bridges_lock:
        bridges = list(_devin_bridges.items())
    return [
        {
            "cwd": k,
            "sessionId": b.session_id,
            "model": b.model,
            "alive": b.alive,
            "resumed": getattr(b, "resumed", False),
        }
        for k, b in bridges
    ]


@app.post("/api/devin/chat", response_model=DevinChatOut)
def devin_chat(body: DevinChatIn):
    if body.cwd:
        bridge = _devin_bridge_for(body.cwd)
    else:
        with _bridges_lock:
            bridge = next(iter(_devin_bridges.values()), None)
        if not bridge or not bridge.alive:
            raise HTTPException(
                status_code=400,
                detail="no live devin session; POST /api/devin/session first or pass cwd",
            )
    try:
        r = bridge.prompt(body.text)
        r["model"] = bridge.model
        _devin_remember(bridge)
        return r
    except AcpError as e:
        raise HTTPException(status_code=502, detail=str(e))


class DevinCancelIn(BaseModel):
    cwd: str | None = None


@app.post("/api/devin/cancel", response_model=StatusOut)
def devin_cancel(body: DevinCancelIn):
    with _bridges_lock:
        if body.cwd:
            d = Path(body.cwd).expanduser().resolve()
            bridge = _devin_bridges.get(str(d))
        else:
            bridge = next(iter(_devin_bridges.values()), None)
    if not bridge or not bridge.alive:
        raise HTTPException(status_code=404, detail="no live devin session")
    bridge.cancel()
    return {"status": "cancel sent"}


# Telegram updates authenticate via X-Telegram-Bot-Api-Secret-Token, not the app bearer.
TELEGRAM_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN")
TELEGRAM_SECRET = os.getenv("TELEGRAM_WEBHOOK_SECRET")
TELEGRAM_CHATS = {int(x) for x in os.getenv("TELEGRAM_CHAT_IDS", "").split(",") if x.strip()}
TELEGRAM_CWD = os.getenv("TELEGRAM_CWD")


def _tg(method: str, **payload) -> dict:
    if not TELEGRAM_TOKEN:
        raise HTTPException(status_code=503, detail="TELEGRAM_BOT_TOKEN unset")
    r = httpx.post(
        f"https://api.telegram.org/bot{TELEGRAM_TOKEN}/{method}",
        json=payload,
        timeout=30,
    )
    r.raise_for_status()
    return r.json()


def _tg_say(chat_id: int, text: str) -> None:
    for i in range(0, max(len(text), 1), 3800):
        _tg("sendMessage", chat_id=chat_id, text=text[i : i + 3800] or "…")


def _tg_upload(method: str, field: str, path: Path, **payload) -> dict:
    with open(path, "rb") as f:
        r = httpx.post(
            f"https://api.telegram.org/bot{TELEGRAM_TOKEN}/{method}",
            data=payload,
            files={field: (path.name, f)},
            timeout=60,
        )
    r.raise_for_status()
    return r.json()


TELEGRAM_VOICE = os.getenv("TELEGRAM_VOICE", "1") != "0"
_VOICE_MAX_CHARS = 1000

PIPER_MODEL = os.getenv("PIPER_MODEL", os.path.expanduser("~/.local/share/piper/en_US-lessac-medium.onnx"))


def _tg_voice(chat_id: int, text: str) -> None:
    if not TELEGRAM_VOICE or not TELEGRAM_TOKEN:
        return
    if not (os.path.exists(PIPER_MODEL) and shutil.which("ffmpeg")):
        return
    snippet = text[:_VOICE_MAX_CHARS]
    with tempfile.TemporaryDirectory() as d:
        wav = Path(d) / "reply.wav"
        ogg = Path(d) / "reply.ogg"
        subprocess.run(
            [sys.executable, "-m", "piper", "--model", PIPER_MODEL, "--output_file", str(wav)],
            input=snippet.encode(),
            check=True,
            timeout=120,
        )
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-c:a", "libopus", str(ogg)],
            check=True,
            timeout=120,
        )
        _tg_upload("sendVoice", "voice", ogg, chat_id=chat_id)


def _tg_download(file_id: str) -> tuple[bytes, str]:
    path = _tg("getFile", file_id=file_id)["result"]["file_path"]
    r = httpx.get(f"https://api.telegram.org/file/bot{TELEGRAM_TOKEN}/{path}", timeout=60)
    r.raise_for_status()
    return r.content, Path(path).suffix or ".oga"


_pending_perm = {}
_PERM_TIMEOUT = 120
_YES = {"yes", "yeah", "yep", "sure", "ok", "approve", "go", "once"}
_YES_ALWAYS = {"always", "session"}
_NO = {"no", "nope", "deny", "cancel", "stop", "dont"}


def _redact(text) -> str:
    return str(text).replace(TELEGRAM_TOKEN, "<redacted>") if TELEGRAM_TOKEN else str(text)


def _perm_hook(params, options):
    chat = next(iter(TELEGRAM_CHATS), None)
    if chat is None:
        return None
    title = ((params.get("toolCall") or {}).get("title") or "run an action").strip().replace("\n", " ")
    ev = threading.Event()
    state = {"event": ev, "yes": None}
    _pending_perm[chat] = state
    try:
        q = f"Devin wants to run: {title[:200]}. Say yes once, always for this session, or no."
        try:
            _tg_voice(chat, q)
        except Exception as ve:
            print(f"telegram voice failed: {_redact(repr(ve))}", flush=True)
        _tg_say(chat, q)
        if not ev.wait(_PERM_TIMEOUT) or not state["yes"]:
            return None
        wants_session = state["yes"] == "always"
        pool = [o for o in options if str(o.get("kind", "")).startswith("allow")]

        def once_pick():
            return (
                next(
                    (o for o in pool if "once" in str(o.get("optionId", "")) or o.get("kind") == "allow_once"),
                    None,
                )
                or next((o for o in pool if o.get("kind") != "allow_always"), None)
                or (pool[0] if pool else None)
            )

        if wants_session:
            pick = next((o for o in pool if "session" in str(o.get("optionId", ""))), None) or once_pick()
        else:
            pick = once_pick()
        return pick["optionId"] if pick else None
    finally:
        _pending_perm.pop(chat, None)


def _perm_mode_apply(b) -> None:
    try:
        saved = Path("data/permission-mode.txt").read_text().strip()
    except Exception:
        saved = ""
    b.permission_mode = saved or b.permission_mode
    b.permission_hook = _perm_hook


_MODE_COMMANDS = {
    "mode auto": "auto",
    "auto mode": "auto",
    "approve all": "auto",
    "mode ask": "ask",
    "ask mode": "ask",
    "ask me": "ask",
    "mode read only": "readonly",
    "read only mode": "readonly",
    "read only": "readonly",
    "chat only": "readonly",
}


def _telegram_handle(chat_id: int, msg: dict) -> None:
    try:
        text = (msg.get("text") or msg.get("caption") or "").strip()
        media = msg.get("voice") or msg.get("audio")
        if media and not text:
            data, suffix = _tg_download(media["file_id"])
            if whisper_available():
                text = _transcribe_bytes(data, suffix)["text"].strip()
            if not text:
                _tg_say(chat_id, "could not transcribe that audio")
                return
        if not text:
            _tg_say(chat_id, "send a voice note or text")
            return
        low = text.lower().strip().strip(".!,")
        st = _pending_perm.get(chat_id)
        if st is not None and low:
            first = low.split()[0].strip(".!,")
            if first in _YES or first in _YES_ALWAYS or first in _NO:
                st["yes"] = "always" if first in _YES_ALWAYS else first in _YES
                st["event"].set()
                ack = "approved for this session" if st["yes"] == "always" else "approved" if st["yes"] else "denied"
                _tg_say(chat_id, ack)
                return
            _tg_say(chat_id, "a permission question is waiting - say yes or no")
            return
        cmd = low.replace("-", " ")
        if cmd in _MODE_COMMANDS:
            b = _devin_bridge_for(TELEGRAM_CWD)
            b.permission_mode = _MODE_COMMANDS[cmd]
            b.permission_hook = _perm_hook
            try:
                Path("data").mkdir(exist_ok=True)
                Path("data/permission-mode.txt").write_text(_MODE_COMMANDS[cmd])
            except Exception:
                pass
            _tg_say(chat_id, f"permission mode: {_MODE_COMMANDS[cmd]}")
            return
        bridge = _devin_bridge_for(TELEGRAM_CWD)
        _perm_mode_apply(bridge)
        reply = bridge.prompt(text).get("reply", "").strip() or "(no reply)"
        try:
            _tg_voice(chat_id, reply)
        except Exception as ve:
            print(f"telegram voice failed: {_redact(repr(ve))}", flush=True)
        _tg_say(chat_id, reply)
    except Exception as e:
        print(f"telegram handle error: {_redact(repr(e))}", flush=True)
        try:
            _tg_say(chat_id, f"error: {_redact(e)}")
        except Exception:
            pass


@app.post("/api/telegram/webhook", response_model=StatusOut)
async def telegram_webhook(request: Request):
    if not TELEGRAM_SECRET or not TELEGRAM_CHATS:
        raise HTTPException(status_code=503, detail="telegram not configured")
    if not hmac.compare_digest(
        request.headers.get("x-telegram-bot-api-secret-token", "").encode(),
        TELEGRAM_SECRET.encode(),
    ):
        raise HTTPException(status_code=403, detail="forbidden")
    update = await request.json()
    msg = update.get("message") or {}
    chat_id = (msg.get("chat") or {}).get("id")
    if chat_id not in TELEGRAM_CHATS:
        return {"status": "ignored"}
    threading.Thread(target=_telegram_handle, args=(chat_id, msg), daemon=True).start()
    return {"status": "ok"}


class TelegramWebhookIn(BaseModel):
    url: str | None = None


@app.post("/api/telegram/set-webhook", response_model=StatusOut)
def telegram_set_webhook(body: TelegramWebhookIn | None = None):
    if not TELEGRAM_SECRET or not TELEGRAM_TOKEN:
        raise HTTPException(status_code=503, detail="telegram not configured")
    base = (body.url if body else None) or os.getenv("SESSION_VOICE_PUBLIC_URL")
    if not base:
        raise HTTPException(
            status_code=400,
            detail="pass url or set SESSION_VOICE_PUBLIC_URL (the tunnel hostname)",
        )
    r = _tg(
        "setWebhook",
        url=f"{base.rstrip('/')}/api/telegram/webhook",
        secret_token=TELEGRAM_SECRET,
        allowed_updates=["message"],
    )
    return {"status": "ok" if r.get("ok") else r.get("description", "failed")}


class TranscriptIn(BaseModel):
    title: str
    text: str
    path: str | None = None


@app.post("/api/transcripts", status_code=201, response_model=PathOut)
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
    tools: bool | None = None
    cwd: str | None = None


def llm_providers_list():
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


@app.get("/api/llm/providers", response_model=list[ProviderOut])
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
        out += [{"provider": "ollama", "model": m, "label": f"Ollama: {m}", "available": True} for m in running]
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


LLM_TOOL_MAX_ROUNDS = 6
_LLM_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read a file under the workspace root by line range. Returns the requested lines plus total line count; page large files by raising start_line.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Path relative to the working directory"},
                    "start_line": {"type": "integer", "description": "1-based line to start from; default 1"},
                    "max_lines": {"type": "integer", "description": "Lines to return; default 200, max 500"},
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_files",
            "description": "List entries in a directory under the workspace root. Names of directories end with /. Use to browse folders and discover file paths before reading. Returns at most 200 entries.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Directory path relative to the working directory; use . for the working directory itself",
                    }
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_files",
            "description": "Search file contents under the workspace root with a regular expression. Returns matches as path:line: text, at most 100 matches. Use to find where something is defined, used, or mentioned.",
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "Regular expression to search for"},
                    "path": {
                        "type": "string",
                        "description": "Directory or file to search, relative to the working directory; default .",
                    },
                },
                "required": ["pattern"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "outbox_status",
            "description": "Check what happened to instructions handed to the Devin agent. Returns recent outbox items with status (queued, approved, processing, sent, failed), the reply Devin gave, and any error. Use after send_instruction when the user asks what happened.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "send_instruction",
            "description": "Queue a coding instruction for the Devin agent working in a named repository directory. Use for anything beyond a trivial local edit. Delivery needs the user's approval; say it is queued, never that it ran.",
            "parameters": {
                "type": "object",
                "properties": {
                    "session": {"type": "string", "description": "Name of the target repository directory"},
                    "instruction": {"type": "string", "description": "The instruction to run"},
                },
                "required": ["session", "instruction"],
            },
        },
    },
]


def _llm_tool_path(raw: str, base: Path) -> Path:
    p = Path(raw)
    p = p if p.is_absolute() else base / p
    resolved = p.resolve()
    root = _repos_root()
    if resolved != root and root not in resolved.parents:
        raise ValueError(f"path outside workspace root: {raw}")
    return resolved


_SEARCH_SKIP_DIRS = {
    ".git",
    "node_modules",
    "dist",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".turbo",
    ".wrangler",
    ".playwright-mcp",
}


def _iter_search_files(root: Path):
    if root.is_file():
        yield root
        return
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SEARCH_SKIP_DIRS]
        for fn in filenames:
            yield Path(dirpath) / fn


def _search_files(root: Path, pattern: str) -> str:
    try:
        rx = re.compile(pattern)
    except re.error as e:
        return json.dumps({"error": f"bad regex: {e}"})
    matches: list[str] = []
    truncated = False
    for fp in _iter_search_files(root):
        try:
            if fp.stat().st_size > 512_000:
                continue
            text = fp.read_text()
        except (OSError, UnicodeDecodeError):
            continue
        per_file = 0
        for i, line in enumerate(text.splitlines(), 1):
            if rx.search(line):
                matches.append(f"{fp.relative_to(_repos_root())}:{i}: {line.strip()[:200]}")
                per_file += 1
            if per_file >= 5 or len(matches) >= 100:
                break
        if len(matches) >= 100:
            truncated = True
            break
    return json.dumps({"matches": matches, "truncated": truncated})


def _llm_tool_run(name: str, args: dict, base: Path) -> str:
    if name == "read_file":
        p = _llm_tool_path(str(args.get("path", "")), base)
        if not p.is_file():
            return json.dumps({"error": f"not a file: {args.get('path')}"})
        try:
            lines = p.read_text().splitlines()
        except UnicodeDecodeError:
            return json.dumps({"error": f"binary or unreadable file: {args.get('path')}"})
        start = max(1, int(args.get("start_line") or 1))
        limit = min(500, max(1, int(args.get("max_lines") or 200)))
        chunk = lines[start - 1 : start - 1 + limit]
        return json.dumps(
            {
                "path": str(p),
                "start_line": start,
                "returned_lines": len(chunk),
                "total_lines": len(lines),
                "more": start - 1 + limit < len(lines),
                "content": "\n".join(chunk),
            }
        )
    if name == "search_files":
        p = _llm_tool_path(str(args.get("path") or "."), base)
        if not p.exists():
            return json.dumps({"error": f"no such path: {args.get('path')}"})
        return _search_files(p, str(args.get("pattern", "")))
    if name == "list_files":
        p = _llm_tool_path(str(args.get("path") or "."), base)
        if not p.is_dir():
            return json.dumps({"error": f"not a directory: {args.get('path')}"})
        entries = sorted(e.name + ("/" if e.is_dir() else "") for e in p.iterdir())
        return json.dumps({"path": str(p), "entries": entries[:200], "truncated": len(entries) > 200})
    if name == "outbox_status":
        items = read_json(OUTBOX_FILE, [])[-10:]
        return json.dumps(
            {
                "items": [
                    {
                        k: i.get(k)
                        for k in ("id", "session", "instruction", "status", "sentTo", "sentAt", "reply", "error")
                    }
                    for i in items
                ]
            }
        )
    if name == "send_instruction":
        session = str(args.get("session", "")).strip()
        instruction = str(args.get("instruction", "")).strip()
        if not session or not instruction:
            return json.dumps({"error": "session and instruction required"})
        item = _outbox_enqueue(session, instruction)
        return json.dumps({"queued": item["id"], "session": session, "note": "queued; runs after user approval"})
    return json.dumps({"error": f"unknown tool {name}"})


def _llm_tool_loop(cfg: dict, model: str, msgs: list[dict], base: Path) -> tuple[str, list[str]]:
    actions: list[str] = []
    for _ in range(LLM_TOOL_MAX_ROUNDS):
        r = httpx.post(
            f"{cfg['base']}/chat/completions",
            headers={"Authorization": f"Bearer {cfg['key']}"},
            json={"model": model, "temperature": 0.4, "messages": msgs, "tools": _LLM_TOOLS},
            timeout=120,
        )
        if r.status_code != 200:
            raise HTTPException(status_code=502, detail=r.text[:500])
        try:
            msg = r.json()["choices"][0]["message"]
        except (ValueError, KeyError, IndexError, TypeError):
            raise HTTPException(status_code=502, detail=f"malformed openrouter response: {r.text[:300]}")
        calls = msg.get("tool_calls") or []
        if not calls:
            return (msg.get("content") or "").strip(), actions
        msgs.append({k: v for k, v in msg.items() if k in ("role", "content", "tool_calls")})
        for call in calls:
            fn = call.get("function", {})
            name = fn.get("name", "?")
            try:
                args = json.loads(fn.get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            try:
                result = _llm_tool_run(name, args, base)
            except Exception as e:
                result = json.dumps({"error": str(e)[:300]})
            actions.append(name)
            msgs.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": result})
    raise HTTPException(status_code=502, detail="tool loop exceeded max rounds")


@app.post("/api/llm/chat", response_model=LlmChatOut)
def llm_chat(body: ChatIn):
    pid = body.provider or "openrouter"
    cfg = llm_providers_list().get(pid)
    if not cfg:
        raise HTTPException(status_code=400, detail=f"unknown provider {pid!r}")
    if pid == "openrouter":
        model = body.model or openrouter_models()[0]
    else:
        model = body.model or os.getenv("OLLAMA_MODEL") or (ollama_models() or [None])[0]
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
    if body.tools:
        if pid != "openrouter":
            raise HTTPException(status_code=400, detail="tools only supported on openrouter")
        base = _llm_tool_path(".", _repos_root() / (body.cwd or "."))
        reply, actions = _llm_tool_loop(cfg, model, msgs, base)
        return {"reply": reply, "model": model, "actions": actions}
    try:
        if pid == "ollama":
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
        content = d["message"]["content"] if pid == "ollama" else d["choices"][0]["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError):
        raise HTTPException(status_code=502, detail=f"malformed {pid} response: {r.text[:300]}")
    return {"reply": content, "model": model}


@app.get("/api/quota", response_model=QuotaOut)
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


@app.get("/api/agent", response_model=AgentOut)
def get_agent():
    try:
        return {"agentId": ensure_agent()}
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


@app.get("/api/sessions", response_model=list[SessionOut])
def list_sessions():
    return read_json(SESSIONS_FILE, [])


@app.post("/api/sessions", status_code=201, response_model=SessionOut)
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
