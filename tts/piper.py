import importlib.util
import shutil
import sys


def piper_command() -> list[str] | None:
    exe = shutil.which("piper")
    if exe:
        return [exe]
    if importlib.util.find_spec("piper") is not None:
        return [sys.executable, "-m", "piper"]
    return None
