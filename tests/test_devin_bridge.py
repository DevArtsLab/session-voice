from pathlib import Path

import devin.bridge as devin_bridge


def test_model_policy_path_expands_home(monkeypatch):
    monkeypatch.setenv("DEVIN_MODEL_POLICY", "~/model-policy.json")

    assert devin_bridge._model_policy_path() == Path.home() / "model-policy.json"


def test_model_policy_path_leaves_unknown_user_literal(monkeypatch):
    raw = "~session_voice_missing_user_00000000000000000000000000000000/model-policy.json"
    monkeypatch.setenv("DEVIN_MODEL_POLICY", raw)

    assert devin_bridge._model_policy_path() == Path(raw)
