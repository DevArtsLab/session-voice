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


def test_redaction_masks_backtick_template_literals():
    redacted = _redact_secret_text("const apiToken = `abc123`;\n", source_file=True)

    assert "apiToken = `<redacted>`" in redacted
    assert "abc123" not in redacted


def test_redaction_masks_multiline_template_literals_without_changing_line_count():
    redacted = _redact_secret_text("const apiToken = `abc\ndef`;\nconsole.log(1)\n", source_file=True)

    assert "abc" not in redacted
    assert "def" not in redacted
    assert len(redacted.splitlines()) == 3


def test_unquoted_redaction_treats_braces_as_plain_value_characters_without_collection_syntax():
    assert _redact_secret_text("password=abc}def") == "password=<redacted>"
    assert _redact_secret_text("password=abc}") == "password=<redacted>"
    assert _redact_secret_text("password={abc}") == "password=<redacted>"


def test_read_and_search_tools_preserve_shell_expansions_and_mask_literals(tmp_path, monkeypatch):
    monkeypatch.setenv("SESSION_VOICE_REPOS_ROOT", str(tmp_path))
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "serve-lan.sh").write_text(
        'echo "token:   $SESSION_VOICE_TOKEN"\n'
        'echo "braced: ${SESSION_VOICE_TOKEN}"\n'
        'SESSION_VOICE_TOKEN="$(openssl rand -hex 32)"\n'
        "SESSION_VOICE_TOKEN=abc123\n"
    )

    read = json.loads(_llm_tool_run("read_file", {"path": "serve-lan.sh"}, repo))
    assert 'echo "token:   $SESSION_VOICE_TOKEN"' in read["content"]
    assert 'echo "braced: ${SESSION_VOICE_TOKEN}"' in read["content"]
    assert 'SESSION_VOICE_TOKEN="$(openssl rand -hex 32)"' in read["content"]
    assert "SESSION_VOICE_TOKEN=<redacted>" in read["content"]
    assert "abc123" not in read["content"]

    found = json.loads(_llm_tool_run("search_files", {"path": ".", "pattern": r"\$SESSION_VOICE_TOKEN"}, repo))
    assert any('echo "token:   $SESSION_VOICE_TOKEN"' in match for match in found["matches"])

    leaked = json.loads(_llm_tool_run("search_files", {"path": ".", "pattern": "abc123"}, repo))
    assert leaked["matches"] == []


def test_read_and_search_tools_mask_yaml_secrets_and_preserve_flow_braces(tmp_path, monkeypatch):
    monkeypatch.setenv("SESSION_VOICE_REPOS_ROOT", str(tmp_path))
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "config.yaml").write_text(
        "- {username: alice, password: placeholder}\n- [{username: alice, password: nested}]\n"
    )

    read = json.loads(_llm_tool_run("read_file", {"path": "config.yaml"}, repo))
    assert "- {username: alice, password: <redacted>}" in read["content"]
    assert "- [{username: alice, password: <redacted>}]" in read["content"]
    assert "placeholder" not in read["content"]

    found = json.loads(_llm_tool_run("search_files", {"path": ".", "pattern": "password"}, repo))
    assert any("password: <redacted>}" in match for match in found["matches"])
    assert all("placeholder" not in match for match in found["matches"])


def test_read_and_search_tools_redact_env_files(tmp_path, monkeypatch):
    monkeypatch.setenv("SESSION_VOICE_REPOS_ROOT", str(tmp_path))
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / ".env.local").write_text("API_TOKEN=abc123\n")

    read = json.loads(_llm_tool_run("read_file", {"path": ".env.local"}, repo))
    assert "API_TOKEN=<redacted>" in read["content"]
    assert "abc123" not in read["content"]

    found = json.loads(_llm_tool_run("search_files", {"path": ".", "pattern": "API_TOKEN"}, repo))
    assert any("API_TOKEN=<redacted>" in match for match in found["matches"])
    assert all("abc123" not in match for match in found["matches"])
