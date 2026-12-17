import json

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from store import APP_ROOT

router = APIRouter()

PROMPTS_FILE = APP_ROOT / "prompts.json"


@router.get("/api/prompts")
def get_prompts():
    return JSONResponse(json.loads(PROMPTS_FILE.read_text()))
