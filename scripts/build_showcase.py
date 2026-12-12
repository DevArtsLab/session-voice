#!/usr/bin/env python3
"""Project wrapper: docs/showcase.html via the devartslab-showcase skill script."""

import os
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SKILL = Path("devartslab-showcase/scripts/build_showcase.py")
candidates = []
if os.environ.get("SHOWCASE_SKILL"):
    candidates.append(Path(os.environ["SHOWCASE_SKILL"]).parent)
if os.environ.get("AGENT_CONFIG_HOME"):
    candidates.append(Path(os.environ["AGENT_CONFIG_HOME"]) / "skills")
candidates += [d / ".agents" / "skills" for d in (REPO, *REPO.parents)]
candidates.append(Path.home() / ".agents" / "skills")
script = next((d / SKILL for d in candidates if (d / SKILL).exists()), None)
if script is None:
    sys.exit(
        "devartslab-showcase skill not found; set SHOWCASE_SKILL to the skill dir or install it under .agents/skills"
    )

subprocess.run(
    [
        sys.executable,
        str(script),
        str(REPO),
        "--eyebrow",
        "Self-hosted voice companion",
        "--headline",
        "Talk to Devin,\nhands-free.",
        "--sub",
        "Voice front-end for Devin, session reader, and live transcription: speak a prompt, hear the reply, queue work for later, transcribe live audio.",
        "--chips",
        "FastAPI, vinext, ElevenLabs Scribe, Devin ACP, OpenRouter / Ollama, faster-whisper, Telegram",
        "--feature-titles",
        "Talk to Devin, Discuss sessions, Transcribe audio",
        "--shots-title",
        "One UI, three voice paths",
        "--diagrams-title",
        "Animated pipelines, generated from code",
        "--footer",
        "session-voice · local-first · localhost:4180",
    ]
    + sys.argv[1:],
    check=True,
)
