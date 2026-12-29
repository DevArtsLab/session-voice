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
MAX_UPLOAD_BYTES = int(os.getenv("TRANSCRIBE_MAX_UPLOAD_BYTES", str(25 * 1024 * 1024)))
MAX_AUDIO_SECONDS = float(os.getenv("TRANSCRIBE_MAX_AUDIO_SECONDS", "600"))
_whisper_model = None
_whisper_lock = threading.Lock()
_transcription_lock = threading.Lock()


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
    if not _transcription_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="another transcription is already running")
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp.write(data)
            path = tmp.name
        try:
            return _transcribe_file(path)
        finally:
            Path(path).unlink(missing_ok=True)
    finally:
        _transcription_lock.release()


def _audio_seconds(path: str) -> float | None:
    import av

    with av.open(path) as container:
        if container.duration:
            return container.duration / 1_000_000
        total = 0.0
        for packet in container.demux(audio=0):
            if packet.duration:
                total += float(packet.duration * packet.time_base)
        return total or None


def _transcribe_file(path: str) -> dict:
    try:
        duration = _audio_seconds(path)
        if duration and duration > MAX_AUDIO_SECONDS:
            raise HTTPException(status_code=413, detail=f"audio exceeds {MAX_AUDIO_SECONDS:.0f} seconds")
    except HTTPException:
        raise
    except Exception:
        pass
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
    suffix = Path(file.filename or "audio.webm").suffix.lower()
    if not suffix or len(suffix) > 10 or not suffix[1:].isalnum():
        suffix = ".webm"
    data = bytearray()
    while chunk := await file.read(1024 * 1024):
        if len(data) + len(chunk) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail=f"upload exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB")
        data.extend(chunk)
    return await asyncio.to_thread(_transcribe_bytes, bytes(data), suffix)
