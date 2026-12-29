import os
import subprocess
import tempfile
import threading
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from core.models import StatusOut, TtsVoiceIn, TtsVoiceOut, TtsVoicesOut
from core.store import TTS_VOICE_FILE, read_json, write_json
from tts.piper import piper_command

router = APIRouter()

# Local neural TTS through a user-installed Piper binary or Python module.
# PIPER_MODEL must point at a .onnx voice; TTS_PIPER=0 disables the endpoint.
PIPER_MODEL = os.path.expanduser(os.getenv("PIPER_MODEL", "~/.local/share/piper/en_US-lessac-medium.onnx"))
PIPER_NAME = Path(PIPER_MODEL).name.removesuffix(".onnx")
PIPER_DIR = Path(PIPER_MODEL).parent
TTS_MAX_CHARS = int(os.getenv("TTS_MAX_CHARS", "4000"))


def installed_voices() -> list[dict]:
    out = []
    if not PIPER_DIR.is_dir():
        return out
    for onnx in sorted(PIPER_DIR.glob("*.onnx")):
        vid = onnx.name.removesuffix(".onnx")
        parts = vid.split("-")
        lang = parts[0].replace("_", " ") if parts else vid
        name = " ".join(parts[1:]) if len(parts) > 1 else vid
        out.append({"id": vid, "label": f"{name} ({lang})"})
    return out


def current_voice() -> str:
    saved = read_json(TTS_VOICE_FILE, {}) or {}
    ids = {v["id"] for v in installed_voices()}
    if saved.get("voice") in ids:
        return saved["voice"]
    return PIPER_NAME


def voice_path(voice_id: str) -> Path:
    return PIPER_DIR / f"{voice_id}.onnx"


_synth_lock = threading.Lock()


class TtsIn(BaseModel):
    text: str = Field(min_length=1, max_length=TTS_MAX_CHARS)


def piper_available() -> bool:
    return os.environ.get("TTS_PIPER", "1") != "0" and piper_command() is not None and len(installed_voices()) > 0


@router.get("/api/tts/providers")
def tts_providers():
    return [
        {
            "provider": "piper",
            "label": f"Local Piper ({PIPER_NAME})",
            "available": piper_available(),
            "note": "runs on API host, free, no internet",
        },
        {
            "provider": "browser",
            "label": "Browser speechSynthesis",
            "available": True,
            "note": "client-side fallback",
        },
    ]


@router.post("/api/tts")
def tts(body: TtsIn):
    if not piper_available():
        raise HTTPException(status_code=503, detail="piper tts unavailable")
    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="empty text")
    command = piper_command()
    if command is None:
        raise HTTPException(status_code=503, detail="piper tts unavailable")
    with tempfile.TemporaryDirectory() as d:
        wav = Path(d) / "speech.wav"
        try:
            with _synth_lock:
                subprocess.run(
                    [
                        *command,
                        "--model",
                        str(voice_path(current_voice())),
                        "--output_file",
                        str(wav),
                    ],
                    input=text.encode(),
                    check=True,
                    timeout=120,
                )
        except (subprocess.SubprocessError, OSError) as e:
            raise HTTPException(status_code=502, detail=f"piper synthesis failed: {e}")
        return Response(wav.read_bytes(), media_type="audio/wav")


@router.get("/api/tts/status", response_model=StatusOut)
def tts_status():
    return {"status": "ok" if piper_available() else "unavailable"}


@router.get("/api/tts/voices", response_model=TtsVoicesOut)
def tts_voices():
    return {"voices": installed_voices(), "current": current_voice()}


@router.post("/api/tts/voice", response_model=TtsVoiceOut)
def set_tts_voice(body: TtsVoiceIn):
    ids = {v["id"] for v in installed_voices()}
    if body.voice not in ids:
        raise HTTPException(status_code=400, detail=f"unknown voice: {body.voice}")
    write_json(TTS_VOICE_FILE, {"voice": body.voice})
    return {"current": body.voice}
