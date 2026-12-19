import json
from types import SimpleNamespace

import pytest

import voice.api as voice


class FakeAgents:
    def __init__(self, fail_update=False):
        self.fail_update = fail_update
        self.updates = []
        self.creates = []

    def update(self, **kwargs):
        self.updates.append(kwargs)
        if self.fail_update:
            raise RuntimeError("update failed")

    def create(self, **kwargs):
        self.creates.append(kwargs)
        return SimpleNamespace(agent_id="agent-new")


def fake_voice_client(monkeypatch, tmp_path, fail_update=False):
    agents = FakeAgents(fail_update=fail_update)
    client = SimpleNamespace(conversational_ai=SimpleNamespace(agents=agents))
    monkeypatch.setattr(voice, "client", client)
    monkeypatch.setattr(voice, "AGENT_FILE", tmp_path / "agent.json")
    return agents


def test_existing_agent_updates_when_config_fingerprint_differs(monkeypatch, tmp_path):
    agents = fake_voice_client(monkeypatch, tmp_path)
    cache = tmp_path / "agent.json"
    cache.write_text(
        json.dumps(
            {
                "agent_id": "agent-1",
                "config_version": voice.AGENT_CONFIG_VERSION,
                "config_fingerprint": "stale",
            }
        )
    )

    assert voice.ensure_agent() == "agent-1"

    assert [u["agent_id"] for u in agents.updates] == ["agent-1"]
    saved = json.loads(cache.read_text())
    assert saved["config_fingerprint"] == voice.agent_config_fingerprint()


def test_existing_agent_is_reused_when_config_fingerprint_matches(monkeypatch, tmp_path):
    agents = fake_voice_client(monkeypatch, tmp_path)
    cache = tmp_path / "agent.json"
    cache.write_text(
        json.dumps(
            {
                "agent_id": "agent-1",
                "config_version": voice.AGENT_CONFIG_VERSION,
                "config_fingerprint": voice.agent_config_fingerprint(),
            }
        )
    )

    assert voice.ensure_agent() == "agent-1"

    assert agents.updates == []


def test_failed_agent_update_leaves_cache_metadata_unchanged(monkeypatch, tmp_path):
    fake_voice_client(monkeypatch, tmp_path, fail_update=True)
    cache = tmp_path / "agent.json"
    original = {
        "agent_id": "agent-1",
        "config_version": voice.AGENT_CONFIG_VERSION,
        "config_fingerprint": "stale",
    }
    cache.write_text(json.dumps(original))

    with pytest.raises(RuntimeError, match="update failed"):
        voice.ensure_agent()

    assert json.loads(cache.read_text()) == original


def test_current_version_agent_without_fingerprint_records_baseline_without_update(monkeypatch, tmp_path):
    agents = fake_voice_client(monkeypatch, tmp_path)
    cache = tmp_path / "agent.json"
    cache.write_text(json.dumps({"agent_id": "agent-1", "config_version": voice.AGENT_CONFIG_VERSION}))

    assert voice.ensure_agent() == "agent-1"

    assert agents.updates == []
    saved = json.loads(cache.read_text())
    assert saved["config_version"] == voice.AGENT_CONFIG_VERSION
    assert saved["config_fingerprint"] == voice.agent_config_fingerprint()
