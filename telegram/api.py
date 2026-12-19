import hmac
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

import httpx
from fastapi import APIRouter, HTTPException, Request

from core.models import StatusOut, TelegramWebhookIn
from core.store import DATA_DIR, PERMISSION_MODE_FILE
from devin.runtime import _devin_bridge_for
from outbox.api import VOICE_PREFIX
from transcribe.api import _transcribe_bytes, whisper_available

router = APIRouter()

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

PIPER_MODEL = os.path.expanduser(os.getenv("PIPER_MODEL", "~/.local/share/piper/en_US-lessac-medium.onnx"))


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
        saved = PERMISSION_MODE_FILE.read_text().strip()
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
                DATA_DIR.mkdir(exist_ok=True)
                PERMISSION_MODE_FILE.write_text(_MODE_COMMANDS[cmd])
            except Exception:
                pass
            _tg_say(chat_id, f"permission mode: {_MODE_COMMANDS[cmd]}")
            return
        bridge = _devin_bridge_for(TELEGRAM_CWD)
        _perm_mode_apply(bridge)
        reply = bridge.prompt(VOICE_PREFIX + text).get("reply", "").strip() or "(no reply)"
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


@router.post("/api/telegram/webhook", response_model=StatusOut)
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


@router.post("/api/telegram/set-webhook", response_model=StatusOut)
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
