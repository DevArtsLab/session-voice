#!/bin/sh
# forget the Devin session link for a repo; next prompt starts fresh
set -eu
cd "$(dirname "$0")/.."
REPO="${1:-$(basename "$(pwd)")}"
python3 - "$REPO" <<'PY'
import json, pathlib, sys
p = pathlib.Path("data/devin-sessions.json")
if not p.exists():
    print("no sessions file; nothing to forget")
    raise SystemExit(0)
d = json.loads(p.read_text())
dropped = [k for k in list(d) if sys.argv[1] in k]
for k in dropped:
    d.pop(k)
p.write_text(json.dumps(d, indent=2))
print("forgot: " + (", ".join(dropped) if dropped else "nothing matched"))
PY
