import json

from llm import _llm_tool_run, _redact_secret_text


def test_redaction_preserves_python_expressions():
    redacted = _redact_secret_text(
        'key = str(d)\ntoken = os.environ["TOKEN"]\n',
        source_file=True,
    )

    assert "key = str(d)" in redacted
    assert 'token = os.environ["TOKEN"]' in redacted
    assert _redact_secret_text("key = str(d)") == "key = str(d)"


def test_redaction_still_masks_literal_secrets():
    assert _redact_secret_text('client_secret = "abc123"', source_file=True) == 'client_secret = "<redacted>"'
    assert _redact_secret_text("api_token: abc123") == "api_token: <redacted>"
    assert _redact_secret_text("api_token: $abc123") == "api_token: <redacted>"
    assert _redact_secret_text('api_token: abc"def') == "api_token: <redacted>"
    assert _redact_secret_text("API_TOKEN=abc123", env_file=True) == "API_TOKEN=<redacted>"


def test_read_and_search_tools_preserve_source_and_mask_secrets(tmp_path, monkeypatch):
    monkeypatch.setenv("SESSION_VOICE_REPOS_ROOT", str(tmp_path))
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "devin_api.py").write_text('key = str(d)\nclient_secret = "abc123"\n')
    (repo / "config.yaml").write_text("api_token: abc123\n")

    read = json.loads(_llm_tool_run("read_file", {"path": "devin_api.py"}, repo))
    assert "key = str(d)" in read["content"]
    assert 'client_secret = "<redacted>"' in read["content"]
    assert "abc123" not in read["content"]

    found = json.loads(_llm_tool_run("search_files", {"path": ".", "pattern": r"key = str\(d\)"}, repo))
    assert any("key = str(d)" in match for match in found["matches"])

    leaked = json.loads(_llm_tool_run("search_files", {"path": ".", "pattern": "abc123"}, repo))
    assert leaked["matches"] == []
