import json

from core.store import APP_ROOT

PROMPTS_FILE = APP_ROOT / "prompts.json"


def load_prompts() -> dict:
    data = json.loads(PROMPTS_FILE.read_text())
    fragments = data.pop("fragments", {})
    return {k: _fill(v, fragments) for k, v in data.items()}


def _fill(text: str, fragments: dict) -> str:
    for name, frag in fragments.items():
        text = text.replace("{" + name + "}", frag)
    return text
