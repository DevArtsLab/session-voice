from pathlib import Path

import devin_bridge


def test_model_policy_path_expands_home(monkeypatch):
    monkeypatch.setenv("DEVIN_MODEL_POLICY", "~/model-policy.json")

    assert devin_bridge._model_policy_path() == Path.home() / "model-policy.json"
