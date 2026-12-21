import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException

from core.models import NoteIn, PathOut, SessionIn, SessionOut, TranscriptIn
from core.store import NOTES_DIR, SESSIONS_FILE, TRANSCRIPTS_DIR, read_json, slugify, write_json

router = APIRouter()


@router.post("/api/notes", status_code=201, response_model=PathOut)
def save_note(body: NoteIn):
    NOTES_DIR.mkdir(exist_ok=True)
    notes_dir = NOTES_DIR
    ts = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    path = notes_dir / f"{ts}-{slugify(body.title)}.md"
    path.write_text(f"# {body.title}\n\n{body.text}\n")
    return {"path": str(path)}


def transcript_body(body: TranscriptIn) -> str:
    marker = f"<!-- session:{body.session} -->\n" if body.session else ""
    return f"# {body.title}\n{marker}\n{body.text}\n"


@router.post("/api/transcripts", status_code=201, response_model=PathOut)
def save_transcript(body: TranscriptIn):
    TRANSCRIPTS_DIR.mkdir(exist_ok=True)
    transcripts_dir = TRANSCRIPTS_DIR
    if body.path:
        existing = transcripts_dir / Path(body.path).name
        if existing.suffix == ".md" and existing.exists():
            existing.write_text(transcript_body(body))
            return {"path": str(existing)}
    ts = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    path = transcripts_dir / f"{ts}-{slugify(body.title)}.md"
    path.write_text(transcript_body(body))
    return {"path": str(path)}


@router.get("/api/sessions", response_model=list[SessionOut])
def list_sessions():
    return read_json(SESSIONS_FILE, [])


@router.post("/api/sessions", status_code=201, response_model=SessionOut)
def create_session(body: SessionIn):
    sessions = read_json(SESSIONS_FILE, [])
    session = {
        "id": str(uuid.uuid4()),
        "title": body.title[:200],
        "text": body.text,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "repo": body.repo,
    }
    sessions.insert(0, session)
    write_json(SESSIONS_FILE, sessions)
    return session


@router.delete("/api/sessions/{session_id}", status_code=204)
def delete_session(session_id: str):
    sessions = read_json(SESSIONS_FILE, [])
    remaining = [s for s in sessions if s["id"] != session_id]
    if len(remaining) == len(sessions):
        raise HTTPException(status_code=404, detail="not found")
    write_json(SESSIONS_FILE, remaining)
    marker = f"<!-- session:{session_id} -->"
    if TRANSCRIPTS_DIR.is_dir():
        for f in TRANSCRIPTS_DIR.glob("*.md"):
            try:
                if marker in f.read_text()[:500]:
                    f.unlink()
            except OSError:
                pass
