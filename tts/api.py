import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from core.models import StatusOut

router = APIRouter()

# Local neural TTS via Piper (same engine the Telegram voice path uses).
# piper-tts must be installed and PIPER_MODEL must point at a .onnx voice;
# the model file is used as-is, no lazy load needed since each call is a
# subprocess. TTS_PIPER=0 disables the endpoint entirely.
PIPER_MODEL = os.path.expanduser(
    os.getenv("PIPER_MODEL", "~/.local/share/piper/en_US-lessac-medium.onnx")
)
PIPER_NAME = Path(PIPER_MODEL).name.removesuffix(".onnx")
TTS_MAX_CHARS = int(os.getenv("TTS_MAX_CHARS", "4000"))
_synth_lock = threading.Lock()


class TtsIn(BaseModel):
    text: str = Field(min_length=1, max_length=TTS_MAX_CHARS)


def piper_available() -> bool:
    return (
        os.environ.get("TTS_PIPER", "1") != "0"
        and importlib.util.find_spec("piper") is not None
        and Path(PIPER_MODEL).exists()
    )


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
    with tempfile.TemporaryDirectory() as d:
        wav = Path(d) / "speech.wav"
        try:
            with _synth_lock:
                subprocess.run(
                    [
                        sys.executable,
                        "-m",
                        "piper",
                        "--model",
                        PIPER_MODEL,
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
