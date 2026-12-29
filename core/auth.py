import asyncio
import hmac
import os
import re
from urllib.parse import urlsplit

import jwt
from fastapi import Request
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse

AUTH_TOKEN = os.getenv("SESSION_VOICE_TOKEN")
if AUTH_TOKEN and not re.fullmatch(r"[ -~]+", AUTH_TOKEN):
    raise RuntimeError("SESSION_VOICE_TOKEN must use printable ASCII characters")

CF_ACCESS_TEAM = os.getenv("CF_ACCESS_TEAM_DOMAIN")
CF_ACCESS_AUD = os.getenv("CF_ACCESS_AUD")

# Declared auth mode: access (Cloudflare Access JWT), token (bearer), or
# local (loopback only). Missing config hard-fails rather than downgrading.
AUTH_MODE = os.getenv("AUTH_MODE", "").strip().lower()
if not AUTH_MODE:
    AUTH_MODE = "access" if CF_ACCESS_TEAM and CF_ACCESS_AUD else ("token" if AUTH_TOKEN else "local")
if AUTH_MODE not in {"access", "token", "local"}:
    raise RuntimeError(f"unknown AUTH_MODE {AUTH_MODE!r}: expected access, token, or local")
if AUTH_MODE == "access" and not (CF_ACCESS_TEAM and CF_ACCESS_AUD):
    raise RuntimeError("AUTH_MODE=access requires CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD")
if AUTH_MODE == "token" and not AUTH_TOKEN:
    raise RuntimeError("AUTH_MODE=token requires SESSION_VOICE_TOKEN")
print(f"auth mode: {AUTH_MODE}")

_access_jwks = jwt.PyJWKClient(f"https://{CF_ACCESS_TEAM}/cdn-cgi/access/certs") if AUTH_MODE == "access" else None
_LOOPBACK = ("127.0.0.1", "::1", "localhost")
_AUTH_EXEMPT = {"/api/telegram/webhook"}  # exact match; enforces its own TELEGRAM_WEBHOOK_SECRET
_SAFE_METHODS = {"GET"}


def _canonical_host(host: str | None) -> str:
    host = (host or "").strip().lower().rstrip(".")
    if host.startswith("[") and host.endswith("]"):
        return host[1:-1]
    return host


def _configured_host(value: str) -> str:
    value = value.strip()
    if not value:
        return ""
    if "://" not in value:
        value = f"https://{value}"
    try:
        return _canonical_host(urlsplit(value).hostname)
    except ValueError:
        return ""


def _trusted_hostnames() -> frozenset[str]:
    hosts = {"127.0.0.1", "localhost", "::1", "voice.devartslab.com"}
    configured = [os.getenv("SESSION_VOICE_PUBLIC_URL", ""), *os.getenv("SESSION_VOICE_ALLOWED_HOSTS", "").split(",")]
    for value in configured:
        host = _configured_host(value)
        if host:
            hosts.add(host)
    return frozenset(hosts)


TRUSTED_HOSTNAMES = _trusted_hostnames()
TRUSTED_HOSTS = tuple(sorted(f"[{host}]" if ":" in host else host for host in TRUSTED_HOSTNAMES))


def add_trusted_host_middleware(app) -> None:
    # Loopback alone is not a trust boundary: DNS rebinding can reach
    # 127.0.0.1 while keeping an attacker-controlled Host header.
    # token mode already requires credentials on every request and is also the
    # LAN deployment mode, so it must accept the operator's LAN hostname.
    if AUTH_MODE in {"access", "local"}:
        app.add_middleware(TrustedHostMiddleware, allowed_hosts=TRUSTED_HOSTS, www_redirect=False)


def _origin_allowed(request: Request) -> bool:
    if request.method in _SAFE_METHODS:
        return True
    origin = request.headers.get("origin")
    if origin is None:
        return True
    try:
        origin_host = _canonical_host(urlsplit(origin).hostname)
    except ValueError:
        return False
    if not origin_host:
        return False
    request_host = _canonical_host(request.url.hostname)
    return origin_host in TRUSTED_HOSTNAMES or origin_host == request_host


def _cf_access_ok(token: str) -> bool:
    try:
        key = _access_jwks.get_signing_key_from_jwt(token)
    except jwt.PyJWKClientConnectionError as e:
        print(f"WARNING: cf-access certs fetch failed: {e}")
        return False
    except Exception:
        return False
    try:
        jwt.decode(
            token,
            key.key,
            algorithms=["RS256"],
            audience=CF_ACCESS_AUD,
            issuer=f"https://{CF_ACCESS_TEAM}",
            options={"require": ["exp"]},
        )
    except Exception:
        return False
    return True


def _auth_deny(request: Request, status: int, detail: str, reason: str) -> JSONResponse:
    client = request.client.host if request.client else "-"
    via_cf = "cf-connecting-ip" in request.headers or "x-sv-cf-connecting-ip" in request.headers
    has_jwt = "cf-access-jwt-assertion" in request.headers or "x-sv-cf-access-jwt-assertion" in request.headers
    print(
        f"auth deny: mode={AUTH_MODE} path={request.url.path} client={client} via_cf={via_cf} has_jwt={has_jwt} reason={reason}"
    )
    return JSONResponse({"detail": detail}, status_code=status)


async def require_token(request: Request, call_next):
    path = request.url.path
    if not path.startswith("/api/") or path in _AUTH_EXEMPT:
        return await call_next(request)
    if not _origin_allowed(request):
        return _auth_deny(request, 403, "forbidden origin", "bad-origin")
    client = request.client.host if request.client else ""
    # cloudflared dials from loopback, so tunnel traffic only shows via this header.
    # the web proxy re-sends stripped cf-* headers under x-sv-* names.
    via_cf = "cf-connecting-ip" in request.headers or "x-sv-cf-connecting-ip" in request.headers
    via_proxy = "x-sv-via-proxy" in request.headers
    local = client in _LOOPBACK and not via_cf and not via_proxy

    if AUTH_MODE == "local":
        if local:
            return await call_next(request)
        return _auth_deny(request, 403, "local mode: loopback clients only", "not-loopback")

    if AUTH_MODE == "token":
        auth = request.headers.get("authorization", "")
        if auth.startswith("Bearer ") and hmac.compare_digest(auth[7:], AUTH_TOKEN):
            return await call_next(request)
        return _auth_deny(request, 401, "unauthorized", "bad-bearer")

    # access: remote requests need a valid Access JWT that arrived via the
    # tunnel; loopback (local dev) stays open.
    if local:
        return await call_next(request)
    token = request.headers.get("cf-access-jwt-assertion") or request.headers.get("x-sv-cf-access-jwt-assertion")
    if token and via_cf and await asyncio.to_thread(_cf_access_ok, token):
        return await call_next(request)
    return _auth_deny(request, 401, "unauthorized", "no-valid-access-jwt")
