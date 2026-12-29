import asyncio
import json
import sys
import time
import types
from fractions import Fraction

import pytest
from fastapi import HTTPException

import outbox.api as outbox_api
import telegram.api as telegram_api
import transcribe.api as transcribe_api
import llm.api as llm_api
from core.models import OutboxSendIn
from llm.api import _search_files


def test_manual_outbox_send_rejects_queued_item(monkeypatch, tmp_path):
    outbox_file = tmp_path / "outbox.json"
    item = {"id": "item-1", "session": "repo", "instruction": "test", "status": "queued"}
    outbox_file.write_text(json.dumps([item]))
    monkeypatch.setattr(outbox_api, "OUTBOX_FILE", outbox_file)

    with pytest.raises(HTTPException) as exc:
        outbox_api.outbox_send("item-1", OutboxSendIn(cwd=None))

    assert exc.value.status_code == 409


def test_named_outbox_target_does_not_fall_back(monkeypatch, tmp_path):
    root = tmp_path / "repos"
    root.mkdir()
    outbox_file = tmp_path / "outbox.json"
    item = {"id": "item-1", "session": "missing", "instruction": "test", "status": "approved"}
    outbox_file.write_text(json.dumps([item]))
    monkeypatch.setattr(outbox_api, "OUTBOX_FILE", outbox_file)
    monkeypatch.setattr(outbox_api, "_repos_root", lambda: root.resolve())
    monkeypatch.setattr(outbox_api, "OUTBOX_TARGET_CWD", str(tmp_path))

    with pytest.raises(HTTPException) as exc:
        outbox_api.outbox_send("item-1", OutboxSendIn(cwd=None))

    assert exc.value.status_code == 404


def test_manual_outbox_send_ignores_cwd_override(monkeypatch, tmp_path):
    root = tmp_path / "repos"
    repo = root / "repo"
    repo.mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    outbox_file = tmp_path / "outbox.json"
    item = {"id": "item-1", "session": "repo", "instruction": "test", "status": "approved"}
    outbox_file.write_text(json.dumps([item]))
    monkeypatch.setattr(outbox_api, "OUTBOX_FILE", outbox_file)
    monkeypatch.setattr(outbox_api, "_repos_root", lambda: root.resolve())
    monkeypatch.setattr(outbox_api, "_devin_remember", lambda bridge: None)
    seen = []

    class FakeBridge:
        cwd = str(repo.resolve())

        def prompt(self, text):
            return {"reply": "ok"}

    def fake_bridge_for(cwd):
        seen.append(cwd)
        return FakeBridge()

    monkeypatch.setattr(outbox_api, "_devin_bridge_for", fake_bridge_for)

    result = outbox_api.outbox_send("item-1", OutboxSendIn(cwd=str(outside)))

    assert result["sentTo"] == str(repo.resolve())
    assert seen == [str(repo.resolve())]


def test_webhook_url_must_match_public_url(monkeypatch):
    monkeypatch.setattr(telegram_api, "TELEGRAM_SECRET", "secret")
    monkeypatch.setattr(telegram_api, "TELEGRAM_TOKEN", "token")
    monkeypatch.setenv("SESSION_VOICE_PUBLIC_URL", "voice.devartslab.com")

    with pytest.raises(HTTPException) as exc:
        telegram_api.telegram_set_webhook(telegram_api.TelegramWebhookIn(url="https://evil.example"))

    assert exc.value.status_code == 400


class OversizedUpload:
    filename = "audio.webm"

    def __init__(self):
        self.sent = False

    async def read(self, size=-1):
        if self.sent:
            return b""
        self.sent = True
        return b"x" * (transcribe_api.MAX_UPLOAD_BYTES + 1)


def test_transcribe_rejects_oversized_upload(monkeypatch):
    monkeypatch.setattr(transcribe_api, "whisper_available", lambda: True)

    with pytest.raises(HTTPException) as exc:
        asyncio.run(transcribe_api.transcribe(OversizedUpload()))

    assert exc.value.status_code == 413


def test_search_rejects_overlong_pattern(tmp_path):
    result = json.loads(_search_files(tmp_path, "x" * 513))

    assert result["error"] == "regex pattern too long"


def test_search_slow_regex_times_out_in_worker(monkeypatch, tmp_path):
    (tmp_path / "input.txt").write_text("a" * 10_000 + "!")
    monkeypatch.setenv("SESSION_VOICE_REPOS_ROOT", str(tmp_path))
    monkeypatch.setattr(llm_api, "_SEARCH_TIMEOUT_SECONDS", 0.2)

    started = time.monotonic()
    result = json.loads(llm_api._search_files(tmp_path, "(a+)+$"))

    assert "timed out" in result["error"]
    assert time.monotonic() - started < 3


def test_transcribe_uses_packet_duration_when_container_duration_is_missing(monkeypatch):
    class FakeContainer:
        duration = None

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def demux(self, audio=0):
            return [types.SimpleNamespace(duration=601, time_base=Fraction(1, 1))]

    fake_av = types.SimpleNamespace(open=lambda path: FakeContainer())
    monkeypatch.setitem(sys.modules, "av", fake_av)

    with pytest.raises(HTTPException) as exc:
        transcribe_api._transcribe_file("unused.webm")

    assert exc.value.status_code == 413
