from contextlib import asynccontextmanager

import truststore
from dotenv import load_dotenv

truststore.inject_into_ssl()

from core.store import APP_ROOT  # noqa: E402
from secretstore import resolve_into_environ  # noqa: E402

_from_keychain = resolve_into_environ(
    [
        "CF_ACCESS_AUD",
        "ELEVENLABS_API_KEY",
        "LLM_API_KEY",
        "OPENROUTER_API_KEY",
        "SESSION_VOICE_TOKEN",
        "TELEGRAM_BOT_TOKEN",
        "TELEGRAM_CHAT_IDS",
        "TELEGRAM_CWD",
        "TELEGRAM_WEBHOOK_SECRET",
    ]
)
if _from_keychain:
    print(f"secrets resolved from keychain: {', '.join(_from_keychain)}")

load_dotenv(APP_ROOT / ".env.local")

from fastapi import FastAPI  # noqa: E402

import core.prompts_api as prompts_api  # noqa: E402
import devin.api as devin_api  # noqa: E402
import devin.runtime as devin_runtime  # noqa: E402
import files.api as files_api  # noqa: E402
import llm.api as llm  # noqa: E402
import outbox.api as outbox  # noqa: E402
import telegram.api as telegram_api  # noqa: E402
import transcribe.api as transcribe  # noqa: E402
import tts.api as tts_api  # noqa: E402
import voice.api as voice  # noqa: E402
from core import auth  # noqa: E402


@asynccontextmanager
async def lifespan(_app):
    if auth.AUTH_MODE == "local":
        print("WARNING: AUTH_MODE=local - /api/ endpoints accept loopback clients only.")
    elif auth.AUTH_MODE == "token" and not auth.AUTH_TOKEN:
        print("WARNING: SESSION_VOICE_TOKEN is unset; set it (see serve-lan.sh) before exposing this server.")
    outbox.start_worker()
    yield
    devin_runtime.close_all_bridges()


app = FastAPI(lifespan=lifespan)
app.middleware("http")(auth.require_token)
auth.add_trusted_host_middleware(app)

for r in (
    files_api.router,
    prompts_api.router,
    voice.router,
    devin_api.router,
    outbox.router,
    llm.router,
    transcribe.router,
    telegram_api.router,
    tts_api.router,
):
    app.include_router(r)
