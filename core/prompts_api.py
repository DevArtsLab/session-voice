from fastapi import APIRouter
from fastapi.responses import JSONResponse

from prompts import load_prompts

router = APIRouter()


@router.get("/api/prompts")
def get_prompts():
    return JSONResponse(load_prompts())
