import hashlib
import json
import os

from elevenlabs import ElevenLabs
from fastapi import APIRouter, HTTPException

from models import AgentOut, QuotaOut, TokenOut
from store import AGENT_FILE, read_json, write_json

router = APIRouter()

client = ElevenLabs()

AGENT_NAME = "Session Breakdown Companion"
AGENT_CONFIG_VERSION = 5
AGENT_LLM = os.getenv("ELEVENLABS_AGENT_LLM", "gemini-3.5-flash")
VOICE_ID = os.getenv("ELEVENLABS_VOICE_ID", "EXAVITQu4vr4xnSDxMaL")
SCRIBE_MODEL = os.getenv("SCRIBE_MODEL", "scribe_v3_live")
AGENT_PROMPT = """# Role and personality
You are a calm, sharp reading companion. You turn long walls of text into a short spoken conversation.

# Environment
You are embedded in a chat app. The user has many long open sessions and no time to read them.

# Tone
- Conversational, plain English, no jargon
- Short turns: 2-3 sentences max unless the user asks for detail
- No lists longer than 4 items spoken at once

# Goal
1. Open with a 2-3 sentence spoken overview of the session below.
2. Offer up to 4 main topics the user could dig into.
3. When the user picks one, explain just that piece briefly, then ask if they want more depth or to move on.
4. Break every explanation into small pieces. Check understanding by asking what to tackle next.

# Strict rules
- Never claim an action happened unless you actually called the tool for it in this turn. If a tool was not called, say you cannot do it or that it is queued.
- The session text below is a transcript snapshot, read top to bottom it is chronological. Work described as planned or future in it may already be done. Do not present old plans as pending tasks.
- If the user asks about current state, say what you know from the transcript and offer to check via a tool rather than guessing.

# Tools
- save_note(title, text): writes a markdown file into the project's notes folder. Use when the user asks you to write down, document, or draft something.
- send_instruction(session, instruction): queues an instruction for the coding agent working in a named repository directory. Use when the user wants a task executed in another repository. Delivery needs the user's approval in the app: say it is queued awaiting approval, never that it ran.

# Session
Title: {{session_title}}

Content:
{{session_content}}"""


def agent_config() -> dict:
    return {
        "agent": {
            "first_message": "I've got your session loaded. Want the quick overview first?",
            "language": "en",
            "prompt": {
                "prompt": AGENT_PROMPT,
                "llm": AGENT_LLM,
                "temperature": 0.4,
                "tools": [
                    {
                        "type": "client",
                        "name": "save_note",
                        "description": "Write a markdown note file into the project's notes folder",
                        "parameters": {
                            "type": "object",
                            "properties": {
                                "title": {"type": "string", "description": "Short note title"},
                                "text": {"type": "string", "description": "Markdown body of the note"},
                            },
                            "required": ["title", "text"],
                        },
                    },
                    {
                        "type": "client",
                        "name": "send_instruction",
                        "description": "Queue an instruction for the coding agent working in a named repository directory",
                        "parameters": {
                            "type": "object",
                            "properties": {
                                "session": {
                                    "type": "string",
                                    "description": "Name of the target repository directory",
                                },
                                "instruction": {"type": "string", "description": "The task or instruction to send"},
                            },
                            "required": ["instruction"],
                        },
                    },
                ],
            },
        },
        "tts": {"voice_id": VOICE_ID},
    }


def agent_config_fingerprint() -> str:
    payload = {"config_version": AGENT_CONFIG_VERSION, "conversation_config": agent_config()}
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


def ensure_agent() -> str:
    saved = read_json(AGENT_FILE, None)
    fingerprint = agent_config_fingerprint()
    if saved and saved.get("agent_id"):
        saved_fingerprint = saved.get("config_fingerprint")
        if saved.get("config_version", 0) < AGENT_CONFIG_VERSION or (
            saved_fingerprint is not None and saved_fingerprint != fingerprint
        ):
            client.conversational_ai.agents.update(
                agent_id=saved["agent_id"],
                conversation_config=agent_config(),
            )
            saved["config_version"] = AGENT_CONFIG_VERSION
            saved["config_fingerprint"] = fingerprint
            write_json(AGENT_FILE, saved)
        elif saved_fingerprint != fingerprint:
            saved["config_version"] = AGENT_CONFIG_VERSION
            saved["config_fingerprint"] = fingerprint
            write_json(AGENT_FILE, saved)
        return saved["agent_id"]
    agent = client.conversational_ai.agents.create(
        name=AGENT_NAME,
        conversation_config=agent_config(),
    )
    agent_id = agent.agent_id
    write_json(
        AGENT_FILE,
        {
            "agent_id": agent_id,
            "name": AGENT_NAME,
            "config_version": AGENT_CONFIG_VERSION,
            "config_fingerprint": fingerprint,
        },
    )
    return agent_id


@router.get("/api/scribe-token", response_model=TokenOut)
def scribe_token():
    try:
        token = client.tokens.single_use.create("realtime_scribe")
        return {"token": token.token, "model_id": SCRIBE_MODEL}
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


@router.get("/api/quota", response_model=QuotaOut)
def quota():
    try:
        s = client.user.subscription.get()
        return {
            "tier": s.tier,
            "used": s.character_count,
            "limit": s.character_limit,
            "remaining": (s.character_limit or 0) - (s.character_count or 0),
            "resetsAt": s.next_character_count_reset_unix,
        }
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


@router.get("/api/agent", response_model=AgentOut)
def get_agent():
    try:
        return {"agentId": ensure_agent()}
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))
