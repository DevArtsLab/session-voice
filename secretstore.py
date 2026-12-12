"""Layered secret resolution: environment first, then macOS Keychain.

Keychain items use service "session-voice" and the variable name as the
account, matching serve-lan.sh. CLI:

    python secretstore.py set NAME      # prompt and store in Keychain
    python secretstore.py check NAME..  # report source: env | keychain | missing
"""

import getpass
import os
import shutil
import subprocess
import sys

SERVICE = "session-voice"


def _keychain_get(name: str) -> str | None:
    if not shutil.which("security"):
        return None
    try:
        out = subprocess.run(
            ["security", "find-generic-password", "-s", SERVICE, "-a", name, "-w"],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except Exception:
        return None
    value = out.stdout.strip()
    return value or None


def _keychain_set(name: str, value: str) -> bool:
    if not shutil.which("security"):
        return False
    out = subprocess.run(
        ["security", "add-generic-password", "-U", "-s", SERVICE, "-a", name, "-w", value],
        capture_output=True,
        timeout=10,
    )
    return out.returncode == 0


def get_secret(name: str) -> str | None:
    return os.getenv(name) or _keychain_get(name)


def resolve_into_environ(names: list[str]) -> list[str]:
    """Fill os.environ from Keychain for unset names. Returns names resolved."""
    resolved = []
    for name in names:
        if os.getenv(name):
            continue
        value = _keychain_get(name)
        if value:
            os.environ[name] = value
            resolved.append(name)
    return resolved


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args:
        sys.exit(__doc__)
    cmd, names = args[0], args[1:]
    if cmd == "set":
        for name in names:
            value = getpass.getpass(f"{name}: ")
            if not value:
                print(f"{name}: skipped (empty)")
                continue
            ok = _keychain_set(name, value)
            print(f"{name}: {'stored in keychain' if ok else 'keychain write failed'}")
    elif cmd == "check":
        for name in names:
            src = "env" if os.getenv(name) else ("keychain" if _keychain_get(name) else "missing")
            print(f"{name}: {src}")
    else:
        sys.exit(__doc__)
