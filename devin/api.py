import json
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException

from core.models import (
    DevinCancelIn,
    DevinChatIn,
    DevinChatOut,
    DevinConversationOut,
    DevinLoadIn,
    DevinModelOut,
    DevinModelSetIn,
    DevinSessionOut,
    DevinStartIn,
    DevinStatusOut,
    DirListOut,
    StatusOut,
    WorkdirAddIn,
    WorkdirOut,
)
from core.store import (
    APP_ROOT,
    DEVIN_SESSIONS_FILE,
    DEVIN_WORKDIRS_FILE,
    _repos_root,
    read_json,
    write_json,
)
from devin.bridge import AcpBridge, AcpError
from devin.runtime import (
    _bridges_lock,
    _devin_bridge_for,
    _devin_bridge_hold,
    _devin_bridge_release,
    _devin_bridges,
    _devin_db_query,
    _devin_forget,
    _devin_remember,
    _devin_session_row,
    _ensure_bridge_slot_locked,
    _resolve_devin_cwd,
    _same_dir,
)

router = APIRouter()


@router.post("/api/devin/session", status_code=201, response_model=DevinSessionOut)
def devin_session(body: DevinStartIn):
    bridge = _devin_bridge_for(body.cwd)
    try:
        return {
            "sessionId": bridge.session_id,
            "cwd": bridge.cwd,
            "model": bridge.model,
            "resumed": getattr(bridge, "resumed", False),
        }
    finally:
        _devin_bridge_release(bridge)


def _live_bridge(cwd: str | None):
    if not cwd:
        return None
    key = str(Path(cwd).expanduser().resolve())
    with _bridges_lock:
        bridge = _devin_bridges.get(key)
        if not bridge or not bridge.alive:
            return None
        return _devin_bridge_hold(bridge)


_MODEL_OPTIONS_FILE = APP_ROOT / "data" / "devin-model-options.json"

_FREE_UIDS_TTL = 3600
_free_uids_cache: tuple[float, frozenset] = (0.0, frozenset())


def _cli_free_uids() -> frozenset:
    global _free_uids_cache
    cached_at, cached = _free_uids_cache
    ttl = _FREE_UIDS_TTL if cached else 60
    if time.time() - cached_at < ttl:
        return cached
    try:
        from devin.bridge import _devin_bin

        out = subprocess.run(
            [_devin_bin(), "models", "list", "--format", "json"],
            capture_output=True,
            text=True,
            timeout=15,
        )
        data = json.loads(out.stdout)

        def walk(node):
            if isinstance(node, list):
                for child in node:
                    yield from walk(child)
                return
            if not isinstance(node, dict):
                return
            if node.get("model_uid"):
                yield node
            for key in ("families", "variants", "models"):
                yield from walk(node.get(key) or [])

        free = frozenset(
            model["model_uid"] for model in walk(data) if str(model.get("cost_tier", "")).lower() == "free"
        )
    except Exception:
        free = frozenset()
    _free_uids_cache = (time.time(), free)
    return free


def _free_first(options: list[dict]) -> list[dict]:
    if not options:
        return options
    free = _cli_free_uids()
    if not free:
        return options
    tagged = [{**o, "name": f"{o['name']} (free)"} if o.get("value") in free else dict(o) for o in options]
    return sorted(tagged, key=lambda o: o.get("value") not in free)


@router.get("/api/devin/model", response_model=DevinModelOut)
def devin_model(cwd: str | None = None):
    bridge = _live_bridge(cwd)
    try:
        if bridge and bridge.session_id and bridge.model_options:
            try:
                write_json(_MODEL_OPTIONS_FILE, bridge.model_options)
            except OSError:
                pass
            return {
                "current": bridge._model_value,
                "name": bridge.model,
                "options": _free_first(bridge.model_options),
            }
        cached = read_json(_MODEL_OPTIONS_FILE, [])
        current = bridge._model_value if bridge and bridge.session_id else None
        name = bridge.model if bridge and bridge.session_id else None
        return {"current": current, "name": name, "options": _free_first(cached)}
    finally:
        _devin_bridge_release(bridge)


@router.post("/api/devin/model", response_model=DevinModelOut)
def devin_model_set(body: DevinModelSetIn):
    value = body.value
    bridge = _live_bridge(body.cwd)
    try:
        if not bridge or not bridge.session_id:
            raise HTTPException(status_code=409, detail="no live Devin session for this repo yet")
        try:
            bridge.set_model(value)
        except AcpError as e:
            raise HTTPException(status_code=502, detail=f"set model failed: {e}")
        return {
            "current": bridge._model_value,
            "name": bridge.model,
            "options": _free_first(bridge.model_options),
        }
    finally:
        _devin_bridge_release(bridge)


def _workdir_entry(p: Path, saved: dict, root: Path) -> dict:
    root = root.resolve()
    is_repo = (p / ".git").exists()
    entry = saved.get(str(p))
    return {
        "path": str(p),
        "name": f"{p.name} (workspace root)" if p == root else p.name,
        "repo": is_repo,
        "current": p == APP_ROOT,
        "voiceCode": p == root or root in p.parents,
        "sessionId": entry["sessionId"] if entry else None,
    }


@router.get("/api/devin/dirs", response_model=DirListOut)
def devin_dirs(path: str | None = None):
    base = Path(path).expanduser() if path else _repos_root()
    resolved = base.resolve()
    if not resolved.is_dir():
        raise HTTPException(status_code=400, detail=f"not a directory: {resolved}")
    parent = resolved.parent
    dirs = []
    try:
        for p in resolved.iterdir():
            try:
                if p.is_dir() and not p.name.startswith("."):
                    dirs.append({"path": str(p), "name": p.name, "repo": (p / ".git").exists()})
            except OSError:
                continue
    except OSError as e:
        raise HTTPException(status_code=502, detail=f"cannot list directory: {e}")
    dirs.sort(key=lambda d: d["name"].casefold())
    return {"path": str(resolved), "parent": str(parent) if parent != resolved else None, "dirs": dirs}


@router.post("/api/devin/workdirs", status_code=201, response_model=WorkdirOut)
def devin_workdir_add(body: WorkdirAddIn):
    resolved = Path(body.path).expanduser().resolve()
    if not resolved.is_dir():
        raise HTTPException(status_code=400, detail=f"not a directory: {resolved}")
    extra = read_json(DEVIN_WORKDIRS_FILE, [])
    if not isinstance(extra, list):
        extra = []
    if str(resolved) not in extra:
        extra.append(str(resolved))
        write_json(DEVIN_WORKDIRS_FILE, extra)
    return _workdir_entry(resolved, read_json(DEVIN_SESSIONS_FILE, {}), _repos_root())


@router.get("/api/devin/workdirs", response_model=list[WorkdirOut])
def devin_workdirs():
    cwd = APP_ROOT
    root = _repos_root()
    saved = read_json(DEVIN_SESSIONS_FILE, {})
    extra = read_json(DEVIN_WORKDIRS_FILE, [])
    if not isinstance(extra, list):
        extra = []
    candidates = {cwd, root.resolve()}
    known = set()
    for key in [*saved.keys(), *extra]:
        try:
            resolved_key = Path(key).expanduser().resolve()
        except OSError:
            continue
        known.add(str(resolved_key))
        candidates.add(resolved_key)
    try:
        if root.is_dir():
            candidates.update(p.resolve() for p in root.iterdir() if p.is_dir() and not p.name.startswith("."))
    except OSError:
        pass
    dirs = []
    for p in candidates:
        if not p.is_dir():
            continue
        entry = _workdir_entry(p, saved, root)
        if p != cwd and not entry["repo"] and not entry["sessionId"] and str(p) not in known:
            continue
        dirs.append(entry)
    dirs.sort(key=lambda d: (d["name"].casefold(), d["name"]))
    return dirs


@router.get("/api/devin/sessions", response_model=list[DevinConversationOut])
def devin_sessions(cwd: str | None = None, limit: int = 50):
    limit = max(1, min(limit, 200))
    sql = (
        "SELECT id, title, model, working_directory, last_activity_at"
        " FROM sessions WHERE hidden = 0"
        " ORDER BY last_activity_at DESC, id DESC"
    )
    out = []

    def append_row(row):
        sid, title, model, wd, ts = row
        if cwd and not _same_dir(wd, cwd):
            return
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

    if not cwd:
        for row in _devin_db_query(f"{sql} LIMIT ?", (limit,)):
            append_row(row)
        return out

    batch_size = max(100, limit)
    offset = 0
    while len(out) < limit:
        rows = _devin_db_query(f"{sql} LIMIT ? OFFSET ?", (batch_size, offset))
        if not rows:
            break
        for row in rows:
            append_row(row)
            if len(out) >= limit:
                break
        if len(rows) < batch_size:
            break
        offset += len(rows)
    return out


@router.post("/api/devin/session/load", response_model=DevinSessionOut)
def devin_session_load(body: DevinLoadIn):
    row = _devin_session_row(body.sessionId)
    base = (row[0] if row else None) or body.cwd
    d = _resolve_devin_cwd(base)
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
        if bridge and not bridge.alive:
            bridge.close()
            _devin_bridges.pop(key, None)
            bridge = None
        try:
            if bridge:
                try:
                    bridge.load_session(body.sessionId)
                except AcpError:
                    bridge.close()
                    _devin_bridges.pop(key, None)
                    bridge = None
            if not bridge:
                _ensure_bridge_slot_locked()
                candidate = AcpBridge(key)
                try:
                    candidate.load_session(body.sessionId)
                except Exception:
                    candidate.close()
                    raise
                bridge = candidate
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


@router.post("/api/devin/session/new", status_code=201, response_model=DevinSessionOut)
def devin_session_new(body: DevinStartIn):
    d = _resolve_devin_cwd(body.cwd)
    key = str(d)
    with _bridges_lock:
        bridge = _devin_bridges.get(key)
        try:
            if not bridge or not bridge.alive:
                _ensure_bridge_slot_locked()
                bridge = AcpBridge(key)
                _devin_bridges[key] = bridge
            bridge.new_session()
            bridge.resumed = False
            _devin_forget(key)
        except (AcpError, OSError) as e:
            raise HTTPException(status_code=502, detail=f"devin acp failed: {e}")
    return {
        "sessionId": bridge.session_id,
        "cwd": bridge.cwd,
        "model": bridge.model,
        "resumed": False,
    }


@router.get("/api/devin/status", response_model=list[DevinStatusOut])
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


@router.post("/api/devin/chat", response_model=DevinChatOut)
def devin_chat(body: DevinChatIn):
    if body.cwd:
        bridge = _devin_bridge_for(body.cwd)
    else:
        with _bridges_lock:
            bridge = _devin_bridge_hold(next(iter(_devin_bridges.values()), None))
        if not bridge or not bridge.alive:
            _devin_bridge_release(bridge)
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
    finally:
        _devin_bridge_release(bridge)


@router.post("/api/devin/cancel", response_model=StatusOut)
def devin_cancel(body: DevinCancelIn):
    with _bridges_lock:
        if body.cwd:
            d = Path(body.cwd).expanduser().resolve()
            bridge = _devin_bridge_hold(_devin_bridges.get(str(d)))
        else:
            bridge = _devin_bridge_hold(next(iter(_devin_bridges.values()), None))
    if not bridge or not bridge.alive:
        _devin_bridge_release(bridge)
        raise HTTPException(status_code=404, detail="no live devin session")
    try:
        bridge.cancel()
    finally:
        _devin_bridge_release(bridge)
    return {"status": "cancel sent"}
