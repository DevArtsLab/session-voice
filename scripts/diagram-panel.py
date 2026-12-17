"""Local command panel for the diagram workflow.

Serves docs/diagrams/panel.html and runs whitelisted commands on demand.
Binds loopback only; no arbitrary command execution.

Run: python3 scripts/diagram-panel.py [port]   (default 8765)
"""

import json
import os
import subprocess
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
PANEL = ROOT / "docs" / "diagrams" / "panel.html"
DIAGRAMS = ROOT / "docs" / "diagrams"
INKSCAPE = os.environ.get("INKSCAPE", "Inkscape")
PORT = 8765
_VENDOR_DIR = DIAGRAMS / "vendor"
_VENDOR_FILES = {p.name: p for p in _VENDOR_DIR.iterdir() if p.is_file()} if _VENDOR_DIR.is_dir() else {}


def _svg(name):
    p = (DIAGRAMS / Path(name).name).resolve()
    if p.parent != DIAGRAMS or p.suffix != ".svg":
        raise ValueError("bad file")
    return p


def run(cmd, arg=""):
    if cmd == "regen":
        return subprocess.run(["make", "diagrams"], cwd=ROOT, capture_output=True, text=True, timeout=60)
    if cmd == "lint":
        return subprocess.run(
            ["uvx", "ruff@0.17.6", "check", "scripts/gen-arch-diagrams.py"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
    if cmd == "format":
        return subprocess.run(
            ["uvx", "ruff@0.17.6", "format", "scripts/gen-arch-diagrams.py"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
    if cmd == "import":
        f = _svg(arg)
        return subprocess.run(
            ["python3", "scripts/gen-arch-diagrams.py", "--import", str(f)],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    if cmd == "inkscape":
        return subprocess.run(
            ["open", "-a", INKSCAPE, str(_svg(arg))],
            capture_output=True,
            text=True,
            timeout=30,
        )
    if cmd == "open":
        return subprocess.run(["open", str(_svg(arg))], capture_output=True, text=True, timeout=30)
    if cmd == "status":
        return subprocess.run(
            ["git", "status", "--short", "docs/diagrams", "scripts/gen-arch-diagrams.py"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
    raise ValueError("unknown command")


class H(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def _send(self, code, body, ctype="text/plain", csp=None):
        data = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        if csp:
            self.send_header("Content-Security-Policy", csp)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/":
            csp = (
                "default-src 'none'; script-src 'unsafe-inline'; "
                "style-src 'self' 'unsafe-inline'; img-src 'self'; "
                "connect-src 'self'; font-src 'self'"
            )
            self._send(200, PANEL.read_text(), "text/html", csp=csp)
        elif path.startswith("/vendor/"):
            p = _VENDOR_FILES.get(path.removeprefix("/vendor/"))
            ctype = {".css": "text/css", ".svg": "image/svg+xml"}.get(p.suffix) if p else None
            if ctype:
                self._send(200, p.read_text(), ctype, csp="default-src 'none'")
            else:
                self._send(404, "not found")
        elif path == "/api/files":
            files = sorted(p.name for p in DIAGRAMS.glob("*.svg"))
            self._send(200, json.dumps(files), "application/json")
        else:
            self._send(404, "not found")

    def do_POST(self):
        if self.path != "/api/run":
            return self._send(404, "not found")
        if self.headers.get("X-Diagram-Panel") != "1":
            return self._send(403, "missing panel header")
        origin = self.headers.get("Origin")
        if origin:
            try:
                parsed = urlsplit(origin)
                allowed = parsed.scheme in {"http", "https"} and parsed.netloc == self.headers.get("Host", "")
            except ValueError:
                allowed = False
            if not allowed:
                return self._send(403, "bad origin")
        try:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            r = run(body.get("cmd", ""), body.get("arg", ""))
            self._send(
                200,
                json.dumps({"code": r.returncode, "out": (r.stdout or "") + (r.stderr or "")}),
                "application/json",
            )
        except Exception as e:
            self._send(200, json.dumps({"code": -1, "out": str(e)}), "application/json")


if __name__ == "__main__":
    import sys

    port = int(sys.argv[1]) if len(sys.argv) > 1 else PORT
    print(f"panel: http://localhost:{port}")
    HTTPServer(("127.0.0.1", port), H).serve_forever()  # NOSONAR loopback-only local dev panel
