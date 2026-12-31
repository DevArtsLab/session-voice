from pathlib import Path

import devin.bridge as devin_bridge


def test_model_policy_path_expands_home(monkeypatch):
    monkeypatch.setenv("DEVIN_MODEL_POLICY", "~/model-policy.json")

    assert devin_bridge._model_policy_path() == Path.home() / "model-policy.json"


def test_model_policy_path_leaves_unknown_user_literal(monkeypatch):
    raw = "~session_voice_missing_user_00000000000000000000000000000000/model-policy.json"
    monkeypatch.setenv("DEVIN_MODEL_POLICY", raw)

    assert devin_bridge._model_policy_path() == Path(raw)


def test_permission_mode_defaults_to_ask(monkeypatch, tmp_path):
    monkeypatch.delenv("DEVIN_PERMISSION_MODE", raising=False)
    monkeypatch.setattr(devin_bridge, "PERMISSION_MODE_FILE", tmp_path / "permission-mode.txt")

    assert devin_bridge._permission_mode() == "ask"


def test_saved_permission_mode_overrides_environment(monkeypatch, tmp_path):
    mode_file = tmp_path / "permission-mode.txt"
    mode_file.write_text("readonly")
    monkeypatch.setenv("DEVIN_PERMISSION_MODE", "auto")
    monkeypatch.setattr(devin_bridge, "PERMISSION_MODE_FILE", mode_file)

    assert devin_bridge._permission_mode() == "readonly"
