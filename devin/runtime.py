import os
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException

from core.store import (
    APP_ROOT,
    DEVIN_CLI_DB,
    DEVIN_SESSIONS_FILE,
    DEVIN_WORKDIRS_FILE,
    _repos_root,
    read_json,
    write_json,
)
from devin.bridge import AcpBridge, AcpConfigError, AcpError

_bridges_lock = threading.Lock()
_devin_bridges: dict[str, AcpBridge] = {}


def _max_bridges() -> int:
    try:
        return max(1, int(os.getenv("DEVIN_MAX_BRIDGES", "8")))
    except ValueError:
        return 8


def _explicit_workdirs() -> set[Path]:
    extra = read_json(DEVIN_WORKDIRS_FILE, [])
    saved = read_json(DEVIN_SESSIONS_FILE, {})
    raw_paths = []
    if isinstance(extra, list):
        raw_paths.extend(str(p) for p in extra)
    if isinstance(saved, dict):
        raw_paths.extend(str(p) for p in saved)
    resolved = set()
    for raw in raw_paths:
        try:
            resolved.add(Path(raw).expanduser().resolve())
        except (OSError, RuntimeError):
            continue
    return resolved


def _resolve_devin_cwd(cwd: str | None) -> Path:
    d = Path(cwd).expanduser().resolve() if cwd else APP_ROOT
    if not d.is_dir():
        raise HTTPException(status_code=400, detail=f"not a directory: {d}")
    root = _repos_root()
    if d != APP_ROOT.resolve() and d != root and d.parent != root and d not in _explicit_workdirs():
        raise HTTPException(status_code=400, detail=f"cwd outside allowed repositories root: {d}")
    return d


def _bridge_busy(bridge: AcpBridge) -> bool:
    lock = getattr(bridge, "_prompt_lock", None)
    return bool(lock and lock.locked())


def _devin_bridge_hold(bridge: AcpBridge | None) -> AcpBridge | None:
    """Lease a bridge already selected under _bridges_lock; release with _devin_bridge_release."""
    if bridge is not None:
        bridge._users = getattr(bridge, "_users", 0) + 1
    return bridge


def _devin_bridge_release(bridge: AcpBridge | None) -> None:
    if bridge is None:
        return
    with _bridges_lock:
        bridge._users = max(0, getattr(bridge, "_users", 0) - 1)


def _ensure_bridge_slot_locked() -> None:
    if len(_devin_bridges) < _max_bridges():
        return
    for key, bridge in list(_devin_bridges.items()):
        if not bridge.alive:
            bridge.close()
            _devin_bridges.pop(key, None)
            return
    idle = [
        (key, bridge)
        for key, bridge in _devin_bridges.items()
        if not _bridge_busy(bridge) and getattr(bridge, "_users", 0) <= 0
    ]
    if not idle:
        raise HTTPException(status_code=429, detail="too many active Devin sessions")
    key, bridge = min(idle, key=lambda item: getattr(item[1], "last_used", 0))
    bridge.close()
    _devin_bridges.pop(key, None)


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
    d = _resolve_devin_cwd(cwd)
    key = str(d)
    with _bridges_lock:
        bridge = _devin_bridges.get(key)
        if not bridge or not bridge.alive:
            bridge = None
            try:
                _ensure_bridge_slot_locked()
                bridge = AcpBridge(key)
                saved_id = _devin_saved_id(key)
                resumed = False
                if saved_id:
                    try:
                        bridge.load_session(saved_id)
                        resumed = True
                    except AcpConfigError:
                        raise
                    except AcpError:
                        _devin_forget(key)
                if not resumed:
                    bridge.new_session()
                bridge.resumed = resumed
                if resumed:
                    _devin_remember(bridge)
            except (AcpError, OSError) as e:
                if bridge is not None:
                    bridge.close()
                raise HTTPException(status_code=502, detail=f"devin acp failed: {e}")
            _devin_bridges[key] = bridge
        _devin_bridge_hold(bridge)
    return bridge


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


def close_all_bridges() -> None:
    with _bridges_lock:
        for bridge in _devin_bridges.values():
            bridge.close()
        _devin_bridges.clear()
