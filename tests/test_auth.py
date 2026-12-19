import asyncio

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from core import auth


def _request(method="POST", host="127.0.0.1:8000", headers=None, client=("127.0.0.1", 50000)):
    raw_headers = [(b"host", host.encode())]
    for name, value in (headers or {}).items():
        raw_headers.append((name.lower().encode(), value.encode()))
    return Request(
        {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": method,
            "scheme": "http",
            "path": "/api/devin/chat",
            "raw_path": b"/api/devin/chat",
            "query_string": b"",
            "root_path": "",
            "headers": raw_headers,
            "client": client,
            "server": ("127.0.0.1", 8000),
        }
    )


def _call_auth(request):
    async def call_next(_request):
        return JSONResponse({"ok": True})

    return asyncio.run(auth.require_token(request, call_next))


def test_loopback_rejects_untrusted_origin():
    request = _request(headers={"origin": "http://rebind.example:8000"})

    response = _call_auth(request)

    assert response.status_code == 403


def test_loopback_allows_local_ui_origin():
    request = _request(headers={"origin": "http://localhost:4180"})

    response = _call_auth(request)

    assert response.status_code == 200


def test_loopback_allows_missing_origin():
    response = _call_auth(_request())

    assert response.status_code == 200


def _app():
    app = FastAPI()
    app.middleware("http")(auth.require_token)
    auth.add_trusted_host_middleware(app)

    @app.post("/api/devin/chat")
    def chat():
        return {"ok": True}

    return app


def test_trusted_host_rejects_rebinding_host():
    client = TestClient(_app(), base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000))

    response = client.post(
        "/api/devin/chat",
        headers={"host": "evil.example:8000", "origin": "http://evil.example:8000"},
        json={"text": "hi"},
    )

    assert response.status_code == 400


def test_trusted_host_allows_loopback_host():
    client = TestClient(_app(), base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000))

    response = client.post("/api/devin/chat", json={"text": "hi"})

    assert response.status_code == 200
