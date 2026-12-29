import json

import pytest
from fastapi import HTTPException

import devin.runtime as devin_runtime
from devin.bridge import AcpConfigError, AcpError


class FakeBridge:
    instances = []
    load_error = None

    def __init__(self, cwd):
        self.cwd = cwd
        self.alive = True
        self.session_id = None
        self.closed = False
        self.loaded = []
        self.created = 0
        FakeBridge.instances.append(self)

    def load_session(self, session_id):
        self.loaded.append(session_id)
        if FakeBridge.load_error:
            raise FakeBridge.load_error
        self.session_id = session_id

    def new_session(self):
        self.created += 1
        self.session_id = "new-session"

    def close(self):
        self.closed = True
        self.alive = False


@pytest.fixture
def fake_runtime(monkeypatch, tmp_path):
    FakeBridge.instances = []
    FakeBridge.load_error = None
    monkeypatch.setattr(devin_runtime, "AcpBridge", FakeBridge)
    monkeypatch.setattr(devin_runtime, "_devin_bridges", {})
    monkeypatch.setattr(devin_runtime, "DEVIN_SESSIONS_FILE", tmp_path / "devin-sessions.json")
    monkeypatch.setattr(devin_runtime, "DEVIN_WORKDIRS_FILE", tmp_path / "devin-workdirs.json")
    root = tmp_path.resolve()
    monkeypatch.setattr(devin_runtime, "_repos_root", lambda: root)
    repo = root / "repo"
    repo.mkdir()
    return repo.resolve()


def test_config_error_after_resume_preserves_saved_session_and_skips_fallback(fake_runtime, tmp_path):
    key = str(fake_runtime)
    sessions_file = tmp_path / "devin-sessions.json"
    sessions_file.write_text(json.dumps({key: {"sessionId": "saved-session"}}))
    FakeBridge.load_error = AcpConfigError("speed rejected")

    with pytest.raises(HTTPException) as exc:
        devin_runtime._devin_bridge_for(key)

    assert exc.value.status_code == 502
    bridge = FakeBridge.instances[0]
    assert bridge.loaded == ["saved-session"]
    assert bridge.created == 0
    assert bridge.closed
    assert json.loads(sessions_file.read_text())[key]["sessionId"] == "saved-session"


def test_load_error_forgets_saved_session_and_creates_fallback(fake_runtime, tmp_path):
    key = str(fake_runtime)
    sessions_file = tmp_path / "devin-sessions.json"
    sessions_file.write_text(json.dumps({key: {"sessionId": "missing-session"}}))
    FakeBridge.load_error = AcpError("session not found")

    bridge = devin_runtime._devin_bridge_for(key)

    assert bridge.loaded == ["missing-session"]
    assert bridge.created == 1
    assert not bridge.closed
    assert key not in json.loads(sessions_file.read_text())


def test_fresh_session_is_not_remembered_until_first_turn(fake_runtime, tmp_path):
    key = str(fake_runtime)
    sessions_file = tmp_path / "devin-sessions.json"

    bridge = devin_runtime._devin_bridge_for(key)

    assert bridge.created == 1
    assert not sessions_file.exists() or key not in json.loads(sessions_file.read_text())


def test_resumed_session_is_remembered(fake_runtime, tmp_path):
    key = str(fake_runtime)
    sessions_file = tmp_path / "devin-sessions.json"
    sessions_file.write_text(json.dumps({key: {"sessionId": "saved-session"}}))

    bridge = devin_runtime._devin_bridge_for(key)

    assert bridge.loaded == ["saved-session"]
    assert bridge.created == 0
    assert json.loads(sessions_file.read_text())[key]["sessionId"] == "saved-session"


def test_cwd_outside_repos_root_is_rejected(fake_runtime, tmp_path):
    outside = tmp_path.parent / f"{tmp_path.name}-outside"
    outside.mkdir()

    with pytest.raises(HTTPException) as exc:
        devin_runtime._devin_bridge_for(str(outside))

    assert exc.value.status_code == 400


def test_explicitly_saved_workdir_outside_repos_root_is_allowed(fake_runtime, tmp_path):
    outside = tmp_path.parent / f"{tmp_path.name}-saved-outside"
    outside.mkdir()
    workdirs_file = tmp_path / "devin-workdirs.json"
    workdirs_file.write_text(json.dumps([str(outside.resolve())]))

    bridge = devin_runtime._devin_bridge_for(str(outside))

    assert bridge.cwd == str(outside.resolve())
    assert bridge.created == 1


def test_bridge_cap_evicts_idle_bridge(fake_runtime, tmp_path, monkeypatch):
    monkeypatch.setenv("DEVIN_MAX_BRIDGES", "1")
    second = fake_runtime.parent / "repo-second"
    second.mkdir()

    first = devin_runtime._devin_bridge_for(str(fake_runtime))
    devin_runtime._devin_bridge_release(first)
    second_bridge = devin_runtime._devin_bridge_for(str(second))

    assert first.closed
    assert second_bridge.alive
    assert list(devin_runtime._devin_bridges) == [str(second.resolve())]


def test_bridge_cap_keeps_held_bridge(fake_runtime, tmp_path, monkeypatch):
    monkeypatch.setenv("DEVIN_MAX_BRIDGES", "1")
    second = fake_runtime.parent / "repo-second"
    second.mkdir()

    first = devin_runtime._devin_bridge_for(str(fake_runtime))
    with pytest.raises(HTTPException) as exc:
        devin_runtime._devin_bridge_for(str(second))
    assert exc.value.status_code == 429
    assert not first.closed
    devin_runtime._devin_bridge_release(first)
