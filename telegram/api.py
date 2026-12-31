import hmac
import json
import os
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request

from core.models import (
    DevinLoadIn,
    DevinModelSetIn,
    DevinStartIn,
    StatusOut,
    TelegramWebhookIn,
    WorkdirAddIn,
)
from core.store import DATA_DIR, PERMISSION_MODE_FILE
from devin.api import (
    devin_model,
    devin_model_set,
    devin_session_load,
    devin_session_new,
    devin_sessions,
    devin_workdir_add,
    devin_workdirs,
)
from devin.runtime import _devin_bridge_for, _devin_bridge_release, _devin_remember
from outbox.api import VOICE_PREFIX
from transcribe.api import _transcribe_bytes, whisper_available
from tts.piper import piper_command

router = APIRouter()

# Telegram updates authenticate via X-Telegram-Bot-Api-Secret-Token, not the app bearer.
TELEGRAM_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN")
TELEGRAM_SECRET = os.getenv("TELEGRAM_WEBHOOK_SECRET")
TELEGRAM_CHATS = {int(x) for x in os.getenv("TELEGRAM_CHAT_IDS", "").split(",") if x.strip()}
TELEGRAM_CWD = os.getenv("TELEGRAM_CWD")

_CHAT_CWD_FILE = DATA_DIR / "telegram-cwd.json"


def _chat_cwd_all() -> dict:
    try:
        return json.loads(_CHAT_CWD_FILE.read_text())
    except Exception:
        return {}


def _chat_cwd_get(chat_id: int) -> str | None:
    return _chat_cwd_all().get(str(chat_id))


def _chat_cwd_set(chat_id: int, cwd: str) -> None:
    all_cwds = _chat_cwd_all()
    all_cwds[str(chat_id)] = cwd
    try:
        DATA_DIR.mkdir(exist_ok=True)
        _CHAT_CWD_FILE.write_text(json.dumps(all_cwds))
    except Exception:
        pass


def _cwd_for(chat_id: int) -> str | None:
    return _chat_cwd_get(chat_id) or TELEGRAM_CWD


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
        _tg("sendMessage", chat_id=chat_id, text=text[i : i + 3800] or "...")


def _tg_keyboard(chat_id: int, text: str, buttons: list[list[tuple[str, str]]]) -> None:
    """Send a message with inline buttons; buttons are (label, callback_data) rows."""
    kb = [[{"text": label, "callback_data": cb} for label, cb in row] for row in buttons]
    _tg("sendMessage", chat_id=chat_id, text=text, reply_markup={"inline_keyboard": kb})


def _tg_edit(chat_id: int, message_id: int | None, text: str, buttons=None) -> None:
    """Edit a picker message in place; falls back to a new message."""
    kb = (
        {"inline_keyboard": [[{"text": label, "callback_data": cb} for label, cb in row] for row in buttons]}
        if buttons is not None
        else {"inline_keyboard": []}
    )
    if message_id is None:
        _tg_keyboard(chat_id, text, buttons or [])
        return
    try:
        _tg(
            "editMessageText",
            chat_id=chat_id,
            message_id=message_id,
            text=text,
            reply_markup=kb,
        )
    except Exception:
        _tg_say(chat_id, text)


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
    command = piper_command()
    if not command or not (os.path.exists(PIPER_MODEL) and shutil.which("ffmpeg")):
        return
    snippet = text[:_VOICE_MAX_CHARS]
    with tempfile.TemporaryDirectory() as d:
        wav = Path(d) / "reply.wav"
        ogg = Path(d) / "reply.ogg"
        subprocess.run(
            [*command, "--model", PIPER_MODEL, "--output_file", str(wav)],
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
    b.refresh_permission_mode()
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


def _pick(items, arg: str):
    """Resolve a 1-based index, exact match or substring pick; None if no match."""
    arg = arg.strip()
    if not arg:
        return None
    if arg.isdigit() and 1 <= int(arg) <= len(items):
        return items[int(arg) - 1]
    low = arg.lower()
    exact = [x for x in items if low in (str(x).lower(),)]
    if exact:
        return exact[0]
    return None


def _dir_name(path: str) -> str:
    return Path(path).name or path


_PAGE = 12


def _repo_picker(chat_id: int, page: int):
    """One page of repo buttons for this chat plus prev/next navigation."""
    dirs = devin_workdirs()
    cwd = _cwd_for(chat_id)
    start = page * _PAGE
    chunk = dirs[start : start + _PAGE]
    rows = [
        [(d["name"] + (" - current" if d["path"] == cwd else ""), f"repo:{start + i + 1}")] for i, d in enumerate(chunk)
    ]
    nav = []
    if start > 0:
        nav.append(("< prev", f"reppg:{page - 1}"))
    if start + _PAGE < len(dirs):
        nav.append(("next >", f"reppg:{page + 1}"))
    if nav:
        rows.append(nav)
    rows.append([("+ Add folder", "repoadd")])
    return rows, len(dirs)


def _cmd_repo(chat_id: int, arg: str) -> bool:
    dirs = devin_workdirs()
    if not arg:
        if not dirs:
            _tg_say(chat_id, "no repos known - add one in the web app first")
            return True
        rows, total = _repo_picker(chat_id, 0)
        _tg_keyboard(chat_id, f"Pick the repo to work in ({total}):", rows)
        return True
    if arg[:4].lower() == "add ":
        try:
            entry = devin_workdir_add(WorkdirAddIn(path=arg[4:].strip()))
            _chat_cwd_set(chat_id, entry["path"])
            _tg_say(chat_id, f"added and working in {entry['name']}")
        except HTTPException as e:
            _tg_say(chat_id, f"add failed: {_redact(e.detail)}")
        except Exception as e:
            _tg_say(chat_id, f"add failed: {_redact(e)}")
        return True
    pick = _pick([d["path"] for d in dirs], arg) or next(
        (d["path"] for d in dirs if arg.lower() in d["name"].lower() or arg.lower() in d["path"].lower()), None
    )
    if not pick:
        return False
    _chat_cwd_set(chat_id, pick)
    _tg_say(chat_id, f"working in {_dir_name(pick)}")
    return True


def _session_new(chat_id: int, cwd: str | None) -> None:
    if not cwd:
        _tg_say(chat_id, "pick a repo first")
        return
    try:
        out = devin_session_new(DevinStartIn(cwd=cwd))
        _tg_say(chat_id, f"new session ready: {out['sessionId'][:8]} in {_dir_name(out['cwd'] or cwd)}")
    except HTTPException as e:
        _tg_say(chat_id, f"new session failed: {_redact(e.detail)}")
    except Exception as e:
        _tg_say(chat_id, f"new session failed: {_redact(e)}")


def _cmd_session(chat_id: int, arg: str) -> bool:
    cwd = _cwd_for(chat_id)
    if not cwd:
        _tg_say(chat_id, "pick a repo first: repo <n>")
        return True
    try:
        items = devin_sessions(cwd, limit=10)
    except Exception:
        items = []
    if not arg:
        if not items:
            _tg_say(chat_id, f"no Devin sessions found for {_dir_name(cwd)}")
            return True
        rows = [[((s["title"] or s["sessionId"])[:40], f"sess:{s['sessionId']}")] for s in items]
        rows.insert(0, [("+ New session", "sessnew")])
        _tg_keyboard(chat_id, f"Sessions in {_dir_name(cwd)}:", rows)
        return True
    if arg.lower() == "new":
        _session_new(chat_id, cwd)
        return True
    pick = _pick([s["sessionId"] for s in items], arg)
    if not pick:
        return False
    try:
        out = devin_session_load(DevinLoadIn(sessionId=pick, cwd=cwd))
        _tg_say(chat_id, f"session ready: {out['sessionId'][:8]} in {_dir_name(out['cwd'] or cwd)}")
    except HTTPException as e:
        _tg_say(chat_id, f"session load failed: {_redact(e.detail)}")
    except Exception as e:
        _tg_say(chat_id, f"session load failed: {_redact(e)}")
    return True


def _model_picker(chat_id: int, page: int):
    """One page of model buttons plus prev/next navigation."""
    cwd = _cwd_for(chat_id)
    info = devin_model(cwd)
    options = info.get("options") or []
    start = page * _PAGE
    chunk = options[start : start + _PAGE]
    rows = [
        [
            (
                f"{o['name']}" + (" - current" if o["value"] == info.get("current") else ""),
                f"model:{start + i + 1}",
            )
        ]
        for i, o in enumerate(chunk)
    ]
    nav = []
    if start > 0:
        nav.append(("< prev", f"modpg:{page - 1}"))
    if start + _PAGE < len(options):
        nav.append(("next >", f"modpg:{page + 1}"))
    if nav:
        rows.append(nav)
    return rows, len(options), cwd


def _cmd_model(chat_id: int, arg: str) -> bool:
    cwd = _cwd_for(chat_id)
    if not cwd:
        _tg_say(chat_id, "pick a repo first: repo <n>")
        return True
    try:
        info = devin_model(cwd)
    except Exception as e:
        _tg_say(chat_id, f"model info failed: {_redact(e)}")
        return True
    options = info.get("options") or []
    if not arg:
        cur = info.get("current") or info.get("name") or "?"
        if not options:
            _tg_say(chat_id, f"model: {cur} (no options listed yet - start a session first)")
            return True
        rows, total, _ = _model_picker(chat_id, 0)
        _tg_keyboard(chat_id, f"Models for {_dir_name(cwd)} ({total}):", rows)
        return True
    pick = _pick([o["value"] for o in options], arg) or next(
        (o["value"] for o in options if arg.lower() in o["name"].lower() or arg.lower() in o["value"].lower()), None
    )
    if not pick:
        return False
    try:
        devin_model_set(DevinModelSetIn(cwd=cwd, value=pick))
        _tg_say(chat_id, f"model set: {pick}")
    except HTTPException as e:
        _tg_say(chat_id, f"model change failed: {_redact(e.detail)}")
    except Exception as e:
        _tg_say(chat_id, f"model change failed: {_redact(e)}")
    return True


def _cmd_status(chat_id: int) -> None:
    cwd = _cwd_for(chat_id)
    lines = [f"repo: {_dir_name(cwd) if cwd else '(none)'}"]
    if cwd:
        try:
            info = devin_model(cwd)
            lines.append(f"model: {info.get('current') or info.get('name') or '?'}")
        except Exception:
            pass
        try:
            b = _devin_bridge_for(cwd)
            try:
                lines.append(f"session: {(b.session_id or 'new')[:12]}")
            finally:
                _devin_bridge_release(b)
        except Exception:
            pass
    _tg_say(chat_id, "\n".join(lines))


def _cmd_help(chat_id: int) -> None:
    _tg_keyboard(
        chat_id,
        "Pick what to manage - anything else you send goes to Devin in the current repo:",
        [
            [("Repo", "menu:repo"), ("Session", "menu:sess")],
            [("Model", "menu:model"), ("Status", "menu:status")],
        ],
    )


_COMMANDS = {
    "repo": _cmd_repo,
    "repos": _cmd_repo,
    "folder": _cmd_repo,
    "session": _cmd_session,
    "sessions": _cmd_session,
    "model": _cmd_model,
    "models": _cmd_model,
}


def _telegram_command(chat_id: int, text: str) -> bool:
    """Handle picker commands; returns True when the message was a command."""
    low = text.lower()
    if low in ("help", "commands", "menu", "start"):
        _cmd_help(chat_id)
        return True
    if low == "status":
        _cmd_status(chat_id)
        return True
    first, _, rest = text.partition(" ")
    first = first.lower()
    # natural phrasing: "use repo 2", "switch to model 3" handled loosely
    if first in ("use", "switch", "work") and rest:
        noun, _, arg = rest.partition(" ")
        if noun.lower() not in _COMMANDS:
            noun, _, arg = arg.partition(" ")
        first, rest = noun.lower(), arg
    fn = _COMMANDS.get(first)
    if not fn:
        return False
    # Unresolved args fall through so prompts like "session the login bug" reach Devin.
    return fn(chat_id, rest)


def _telegram_callback(chat_id: int, message_id: int | None, data: str) -> None:
    """Button taps from inline keyboards; the picker message updates in place."""
    kind, _, val = data.partition(":")
    try:
        if kind == "noop":
            return
        if kind == "menu":
            if val == "repo":
                rows, total = _repo_picker(chat_id, 0)
                _tg_edit(chat_id, message_id, f"Pick the repo to work in ({total}):", rows)
            elif val == "sess":
                cwd0 = _cwd_for(chat_id)
                items0 = devin_sessions(cwd0, limit=10) if cwd0 else []
                if not items0:
                    _tg_edit(
                        chat_id,
                        message_id,
                        f"No Devin sessions found for {_dir_name(cwd0)}." if cwd0 else "Pick a repo first.",
                        [[("Repos", "menu:repo")]],
                    )
                else:
                    rows = [[((s["title"] or s["sessionId"])[:40], f"sess:{s['sessionId']}")] for s in items0]
                    rows.insert(0, [("+ New session", "sessnew")])
                    _tg_edit(chat_id, message_id, f"Sessions in {_dir_name(cwd0)}:", rows)
            elif val == "model":
                try:
                    rows, total, cwd0 = _model_picker(chat_id, 0)
                    _tg_edit(chat_id, message_id, f"Models for {_dir_name(cwd0)} ({total}):", rows)
                except Exception as e:
                    _tg_edit(chat_id, message_id, f"Failed: {_redact(e)}")
            elif val == "status":
                _cmd_status(chat_id)
            return
        if kind == "reppg":
            rows, total = _repo_picker(chat_id, int(val) if val.isdigit() else 0)
            _tg_edit(chat_id, message_id, f"Pick the repo to work in ({total}):", rows)
            return
        if kind == "repo":
            dirs = devin_workdirs()
            if val.isdigit() and 1 <= int(val) <= len(dirs):
                pick = dirs[int(val) - 1]["path"]
                _chat_cwd_set(chat_id, pick)
                _tg_edit(
                    chat_id,
                    message_id,
                    f"Working in {_dir_name(pick)} - anything you send now goes to Devin there.",
                    [[("Sessions", "menu:sess"), ("Model", "menu:model"), ("Status", "menu:status")]],
                )
            else:
                rows, total = _repo_picker(chat_id, 0)
                _tg_edit(chat_id, message_id, f"Pick the repo to work in ({total}):", rows)
            return
        if kind == "repoadd":
            _tg_edit(
                chat_id,
                message_id,
                "Send me the full path of the folder to add, like:\nrepo add /path/to/your-repo",
                [[("< back", "menu:repo")]],
            )
            return
        if kind == "sessnew":
            cwd0 = _cwd_for(chat_id)
            if not cwd0:
                _tg_edit(chat_id, message_id, "Pick a repo first.", [[("Repos", "menu:repo")]])
                return
            try:
                out = devin_session_new(DevinStartIn(cwd=cwd0))
                _tg_edit(
                    chat_id,
                    message_id,
                    f"New session ready: {out['sessionId'][:8]} in {_dir_name(out['cwd'] or cwd0)}.",
                    [[("Status", "menu:status")]],
                )
            except HTTPException as e:
                _tg_edit(chat_id, message_id, f"New session failed: {_redact(e.detail)}")
            except Exception as e:
                _tg_edit(chat_id, message_id, f"New session failed: {_redact(e)}")
            return
        if kind == "sess":
            cwd = _cwd_for(chat_id)
            if not cwd:
                _tg_edit(chat_id, message_id, "Pick a repo first.", [[("Repos", "menu:repo")]])
                return
            out = devin_session_load(DevinLoadIn(sessionId=val, cwd=cwd))
            _tg_edit(
                chat_id,
                message_id,
                f"Session ready: {out['sessionId'][:8]} in {_dir_name(out['cwd'] or cwd)}.",
            )
            return
        if kind == "modpg":
            try:
                rows, total, cwd = _model_picker(chat_id, int(val) if val.isdigit() else 0)
            except Exception as e:
                _tg_edit(chat_id, message_id, f"Failed: {_redact(e)}")
                return
            _tg_edit(chat_id, message_id, f"Models for {_dir_name(cwd)} ({total}):", rows)
            return
        if kind == "model":
            cwd = _cwd_for(chat_id)
            if not cwd:
                _tg_edit(chat_id, message_id, "Pick a repo first.", [[("Repos", "menu:repo")]])
                return
            opts = devin_model(cwd).get("options") or []
            if val.isdigit() and 1 <= int(val) <= len(opts):
                pick = opts[int(val) - 1]
                devin_model_set(DevinModelSetIn(cwd=cwd, value=pick["value"]))
                _tg_edit(chat_id, message_id, f"Model set: {pick['name']}.")
            else:
                try:
                    rows, total, cwd2 = _model_picker(chat_id, 0)
                    _tg_edit(chat_id, message_id, f"Models for {_dir_name(cwd2)} ({total}):", rows)
                except Exception as e:
                    _tg_edit(chat_id, message_id, f"Failed: {_redact(e)}")
            return
    except HTTPException as e:
        _tg_edit(chat_id, message_id, f"Failed: {_redact(e.detail)}")
    except Exception as e:
        _tg_edit(chat_id, message_id, f"Failed: {_redact(e)}")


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
        if _telegram_command(chat_id, text.strip().strip(".!,")):
            return
        cmd = low.replace("-", " ")
        if cmd in _MODE_COMMANDS:
            b = _devin_bridge_for(_cwd_for(chat_id))
            try:
                b.permission_mode = _MODE_COMMANDS[cmd]
                b.permission_hook = _perm_hook
            finally:
                _devin_bridge_release(b)
            try:
                DATA_DIR.mkdir(exist_ok=True)
                PERMISSION_MODE_FILE.write_text(_MODE_COMMANDS[cmd])
            except Exception:
                pass
            _tg_say(chat_id, f"permission mode: {_MODE_COMMANDS[cmd]}")
            return
        bridge = _devin_bridge_for(_cwd_for(chat_id))
        try:
            _perm_mode_apply(bridge)
            reply = bridge.prompt(VOICE_PREFIX + text).get("reply", "").strip() or "(no reply)"
            _devin_remember(bridge)
        finally:
            _devin_bridge_release(bridge)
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
    cb = update.get("callback_query")
    if cb:
        chat_id = ((cb.get("message") or {}).get("chat") or {}).get("id")
        if chat_id in TELEGRAM_CHATS:
            try:
                _tg("answerCallbackQuery", callback_query_id=cb["id"])
            except Exception:
                pass
            mid = (cb.get("message") or {}).get("message_id")
            threading.Thread(target=_telegram_callback, args=(chat_id, mid, cb.get("data") or ""), daemon=True).start()
        return {"status": "ok"}
    msg = update.get("message") or {}
    chat_id = (msg.get("chat") or {}).get("id")
    if chat_id not in TELEGRAM_CHATS:
        return {"status": "ignored"}
    threading.Thread(target=_telegram_handle, args=(chat_id, msg), daemon=True).start()
    return {"status": "ok"}


def _webhook_base(value: str) -> str:
    raw = value.strip()
    if "://" not in raw:
        raw = f"https://{raw}"
    parsed = urlsplit(raw)
    if (
        parsed.scheme != "https"
        or not parsed.netloc
        or parsed.username
        or parsed.password
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
    ):
        raise HTTPException(status_code=400, detail="webhook base must be an HTTPS host")
    return f"https://{parsed.netloc.lower()}"


@router.post("/api/telegram/set-webhook", response_model=StatusOut)
def telegram_set_webhook(body: TelegramWebhookIn | None = None):
    if not TELEGRAM_SECRET or not TELEGRAM_TOKEN:
        raise HTTPException(status_code=503, detail="telegram not configured")
    configured = os.getenv("SESSION_VOICE_PUBLIC_URL")
    if not configured:
        raise HTTPException(status_code=400, detail="set SESSION_VOICE_PUBLIC_URL (the tunnel hostname)")
    base = _webhook_base(configured)
    if body and body.url and _webhook_base(body.url) != base:
        raise HTTPException(status_code=400, detail="webhook url must use SESSION_VOICE_PUBLIC_URL")
    r = _tg(
        "setWebhook",
        url=f"{base}/api/telegram/webhook",
        secret_token=TELEGRAM_SECRET,
        allowed_updates=["message", "callback_query"],
    )
    return {"status": "ok" if r.get("ok") else r.get("description", "failed")}
