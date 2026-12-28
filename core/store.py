import json
import os
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = APP_ROOT / "data"
NOTES_DIR = APP_ROOT / "notes"
TRANSCRIPTS_DIR = APP_ROOT / "transcripts"
PERMISSION_MODE_FILE = DATA_DIR / "permission-mode.txt"
SESSIONS_FILE = DATA_DIR / "sessions.json"
AGENT_FILE = DATA_DIR / "agent.json"
OUTBOX_FILE = DATA_DIR / "outbox.json"
DEVIN_SESSIONS_FILE = DATA_DIR / "devin-sessions.json"
DEVIN_WORKDIRS_FILE = DATA_DIR / "devin-workdirs.json"
ELEVENLABS_LLM_FILE = DATA_DIR / "elevenlabs-llm.json"
TTS_VOICE_FILE = DATA_DIR / "tts-voice.json"
DEVIN_CLI_DB = Path(
    os.getenv("DEVIN_SESSIONS_DB")
    or Path(os.getenv("DEVIN_SESSIONS_DIR", Path.home() / ".local/share/devin/cli")) / "sessions.db"
)
DATA_DIR.mkdir(exist_ok=True)


def read_json(path: Path, fallback):
    return json.loads(path.read_text()) if path.exists() else fallback


def write_json(path: Path, value) -> None:
    path.write_text(json.dumps(value, indent=2))


def slugify(title: str) -> str:
    slug = "".join(c.lower() if c.isalnum() else "-" for c in title).strip("-")
    return "-".join(s for s in slug.split("-") if s)[:60] or "note"


def _repos_root() -> Path:
    configured = os.getenv("SESSION_VOICE_REPOS_ROOT")
    return Path(configured).expanduser().resolve() if configured else APP_ROOT.parent
