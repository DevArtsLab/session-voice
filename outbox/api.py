import os
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException

from core.models import InstructionIn, OutboxItem, OutboxSendIn, OutboxSendOut
from core.store import OUTBOX_FILE, _repos_root, read_json, write_json
from devin.bridge import AcpError
from devin.runtime import (
    _bridges_lock,
    _devin_bridge_for,
    _devin_bridge_release,
    _devin_bridges,
    _devin_remember,
)

router = APIRouter()

_outbox_lock = threading.Lock()
OUTBOX_POLL_S = float(os.getenv("OUTBOX_POLL_SECONDS", "3"))
OUTBOX_TARGET_CWD = os.getenv("OUTBOX_TARGET_CWD")
VOICE_PREFIX = "Reply in one short spoken-style line, no lists, no markdown. Instruction: "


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
        cutoff = datetime.now(timezone.utc).timestamp() - 600

        def recent(i):
            try:
                return datetime.fromisoformat(i.get("createdAt", "")).timestamp() > cutoff
            except ValueError:
                return False

        dupe = next(
            (
                i
                for i in outbox
                if i.get("session") == session
                and i.get("instruction") == instruction
                and (i.get("status") in ("queued", "approved", "processing") or recent(i))
            ),
            None,
        )
        if dupe:
            raise HTTPException(
                status_code=409,
                detail="identical instruction already in flight; not re-queued",
            )
        outbox.append(item)
        write_json(OUTBOX_FILE, outbox)
    return item


@router.post("/api/instructions", status_code=201, response_model=OutboxItem)
def send_instruction(body: InstructionIn):
    return _outbox_enqueue(body.session, body.instruction)


@router.get("/api/outbox", response_model=list[OutboxItem])
def list_outbox():
    return read_json(OUTBOX_FILE, [])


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
    raise HTTPException(status_code=404, detail=f"repository not found: {name}")


def _outbox_deliver(item: dict) -> None:
    try:
        bridge = _devin_bridge_for(_outbox_target(item))
        try:
            r = bridge.prompt(VOICE_PREFIX + item["instruction"])
            _devin_remember(bridge)
        finally:
            _devin_bridge_release(bridge)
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


@router.post("/api/outbox/{item_id}/send", response_model=OutboxSendOut)
def outbox_send(item_id: str, body: OutboxSendIn):
    with _outbox_lock:
        outbox = read_json(OUTBOX_FILE, [])
        item = next((i for i in outbox if i["id"] == item_id), None)
        if not item:
            raise HTTPException(status_code=404, detail="not found")
        if item["status"] not in ("approved", "failed"):
            raise HTTPException(status_code=409, detail="approve the instruction before sending")
        item["status"] = "processing"
        write_json(OUTBOX_FILE, outbox)
    try:
        bridge = _devin_bridge_for(_outbox_target(item))
        try:
            r = bridge.prompt(VOICE_PREFIX + item["instruction"])
            _devin_remember(bridge)
        finally:
            _devin_bridge_release(bridge)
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


@router.post("/api/outbox/{item_id}/approve", response_model=OutboxItem)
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


def start_worker() -> None:
    _outbox_reset_stale()
    threading.Thread(target=_outbox_worker, daemon=True).start()
