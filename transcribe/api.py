import asyncio
import importlib.util
import os
import tempfile
import threading
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile

from core.models import TranscribeOut, TranscribeProviderOut

router = APIRouter()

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


@router.get("/api/transcribe/providers", response_model=list[TranscribeProviderOut])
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


@router.post("/api/transcribe", response_model=TranscribeOut)
async def transcribe(file: UploadFile = File(...)):
    if not whisper_available():
        raise HTTPException(
            status_code=503,
            detail="faster-whisper not installed: pip install faster-whisper",
        )
    suffix = Path(file.filename or "audio.webm").suffix or ".webm"
    data = await file.read()
    return await asyncio.to_thread(_transcribe_bytes, data, suffix)
