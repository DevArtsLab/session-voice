import json

from llm.api import _llm_tool_run, _redact_secret_text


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
    assert _redact_secret_text("password:\n  abc123\n") == "password:\n  <redacted>\n"
    assert _redact_secret_text('password =\n  "abc123"\n') == 'password =\n  "<redacted>"\n'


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
    redacted = _redact_secret_text("const apiToken = `abc123`;\n", source_file=True, backtick_strings=True)

    assert "apiToken = `<redacted>`" in redacted
    assert "abc123" not in redacted


def test_redaction_masks_multiline_template_literals_without_changing_line_count():
    redacted = _redact_secret_text(
        "const apiToken = `abc\ndef`;\nconsole.log(1)\n", source_file=True, backtick_strings=True
    )

    assert "abc" not in redacted
    assert "def" not in redacted
    assert len(redacted.splitlines()) == 3


def test_markdown_inline_code_does_not_start_multiline_backtick_redaction():
    markdown = (
        "- Browser access: open the printed `?token=` URL once per device or enter the token when prompted.\n"
        "- Mic and voice: require a secure context; other devices get typed input unless the app is served over HTTPS.\n"
        "\n"
        "## Pages\n"
        "\n"
        "| Path | Purpose |\n"
        "| ---- | ------- |\n"
        "| `/`  | Talk to Devin in a selected repo. |\n"
    )

    assert _redact_secret_text(markdown) == markdown


def test_read_file_preserves_markdown_inline_code_spans(tmp_path, monkeypatch):
    monkeypatch.setenv("SESSION_VOICE_REPOS_ROOT", str(tmp_path))
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "README.md").write_text(
        "- Browser access: open the printed `?token=` URL once per device or enter the token when prompted.\n"
        "- Mic and voice: require a secure context; other devices get typed input unless served over HTTPS.\n"
        "\n"
        "## Pages\n"
        "\n"
        "| Path | Purpose |\n"
        "| --- | --- |\n"
        "| `/` | Talk to Devin. |\n"
    )

    read = json.loads(_llm_tool_run("read_file", {"path": "README.md"}, repo))

    assert "`?token=` URL once per device" in read["content"]
    assert "require a secure context" in read["content"]
    assert "| `/` | Talk to Devin. |" in read["content"]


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
        'SESSION_VOICE_TOKEN="${SESSION_VOICE_TOKEN:-fallback123}"\n'
        "SESSION_VOICE_TOKEN=abc123\n"
    )

    read = json.loads(_llm_tool_run("read_file", {"path": "serve-lan.sh"}, repo))
    assert 'echo "token:   $SESSION_VOICE_TOKEN"' in read["content"]
    assert 'echo "braced: ${SESSION_VOICE_TOKEN}"' in read["content"]
    assert 'SESSION_VOICE_TOKEN="$(openssl rand -hex 32)"' in read["content"]
    assert "SESSION_VOICE_TOKEN=<redacted>" in read["content"]
    assert 'SESSION_VOICE_TOKEN="${SESSION_VOICE_TOKEN:-<redacted>}"' in read["content"]
    assert "abc123" not in read["content"]
    assert "fallback123" not in read["content"]

    found = json.loads(_llm_tool_run("search_files", {"path": ".", "pattern": r"\$SESSION_VOICE_TOKEN"}, repo))
    assert any('echo "token:   $SESSION_VOICE_TOKEN"' in match for match in found["matches"])

    leaked = json.loads(_llm_tool_run("search_files", {"path": ".", "pattern": "abc123"}, repo))
    assert leaked["matches"] == []

    leaked = json.loads(_llm_tool_run("search_files", {"path": ".", "pattern": "fallback123"}, repo))
    assert leaked["matches"] == []


def test_shell_parameter_expansion_fallback_literals_are_redacted():
    assert (
        _redact_secret_text('password="${fallback:-abc123}"', shell_file=True) == 'password="${fallback:-<redacted>}"'
    )
    assert _redact_secret_text('password="${fallback-abc123}"', shell_file=True) == 'password="${fallback-<redacted>}"'
    assert _redact_secret_text("password=${fallback:=abc123}", shell_file=True) == "password=${fallback:=<redacted>}"
    assert (
        _redact_secret_text('echo "password: ${fallback:-abc123}"', shell_file=True)
        == 'echo "password: ${fallback:-<redacted>}"'
    )
    assert _redact_secret_text('echo "${password-abc123}"', shell_file=True) == 'echo "${password-<redacted>}"'
    assert (
        _redact_secret_text('PASSWORD="${PASSWORD:-correct horse battery staple}"', shell_file=True)
        == 'PASSWORD="${PASSWORD:-<redacted>}"'
    )
    assert (
        _redact_secret_text("password=${fallback:-correct horse battery staple}", shell_file=True)
        == "password=${fallback:-<redacted>}"
    )


def test_shell_redaction_preserves_dynamic_expansions_and_benign_defaults():
    assert (
        _redact_secret_text('SESSION_VOICE_TOKEN="$(openssl rand -hex 32)"', shell_file=True)
        == 'SESSION_VOICE_TOKEN="$(openssl rand -hex 32)"'
    )
    assert _redact_secret_text('PORT="${PORT:-8000}"', shell_file=True) == 'PORT="${PORT:-8000}"'
    assert (
        _redact_secret_text('echo "token:   $SESSION_VOICE_TOKEN"', shell_file=True)
        == 'echo "token:   $SESSION_VOICE_TOKEN"'
    )


def test_shell_defaults_redact_embedded_secret_assignments():
    assert (
        _redact_secret_text("x=${FALLBACK:-password=abc123}", shell_file=True) == "x=${FALLBACK:-password=<redacted>}"
    )
    assert (
        _redact_secret_text('x=${FALLBACK:-password="abc123"}', shell_file=True)
        == 'x=${FALLBACK:-password="<redacted>"}'
    )


def test_shell_fallback_single_quoted_trailing_backslash_is_redacted():
    assert (
        _redact_secret_text("PASSWORD=${DEFAULT:-'credential\\'}", shell_file=True) == "PASSWORD=${DEFAULT:-<redacted>}"
    )


def test_shell_context_does_not_cross_adjacent_assignments():
    line = 'TOKEN="$TOKEN" PORT="${PORT:-8000}" run'
    assert _redact_secret_text(line, shell_file=True) == line
    assert (
        _redact_secret_text('TOKEN="$TOKEN" PASSWORD="${PASSWORD:-abc123}" run', shell_file=True)
        == 'TOKEN="$TOKEN" PASSWORD="${PASSWORD:-<redacted>}" run'
    )


def test_quoted_secret_before_colon_is_not_mistaken_for_a_key():
    assert _redact_secret_text('PASSWORD="abc123":\n', shell_file=True) == 'PASSWORD="<redacted>":\n'
    assert _redact_secret_text("PASSWORD='abc123':suffix", shell_file=True) == "PASSWORD='<redacted>':suffix"


def test_shell_unquoted_secret_values_may_end_in_colons():
    assert _redact_secret_text("PASSWORD=abc:", shell_file=True) == "PASSWORD=<redacted>"
    assert _redact_secret_text("PASSWORD=abc: \n", shell_file=True) == "PASSWORD=<redacted> \n"


def test_shell_nested_yaml_keys_are_not_consumed_as_colon_terminated_values():
    text = "cat <<EOF\npassword:\n  token: abc123\nEOF\n"

    assert _redact_secret_text(text, shell_file=True) == "cat <<EOF\npassword:\n  token: <redacted>\nEOF\n"


def test_read_file_preserves_pnpm_lockfile_dependency_versions_and_masks_yaml_passwords(tmp_path, monkeypatch):
    monkeypatch.setenv("SESSION_VOICE_REPOS_ROOT", str(tmp_path))
    repo = tmp_path / "repo"
    repo.mkdir()
    version = "0.2.2(@types/react-dom@19.3.0(@types/react@19.3.4))(@types/react@19.3.4)(react-dom@19.3.1(react@19.3.1))(react@19.3.1)"
    (repo / "pnpm-lock.yaml").write_text(
        "lockfileVersion: '9.0'\n"
        "\n"
        "snapshots:\n"
        "\n"
        "  radix-ui@1.8.2:\n"
        "    dependencies:\n"
        f"      '@radix-ui/react-one-time-password-field': {version}\n"
        f"      '@radix-ui/react-password-toggle-field': {version}\n"
        "    peerDependencies:\n"
        "      '@scope/password-field': '>=0.2.2 <1.0.0'\n"
        "      password-lite: ^0.2.2\n"
    )
    (repo / "config.yaml").write_text("dependencies:\n  password: abc123\n")

    read = json.loads(_llm_tool_run("read_file", {"path": "pnpm-lock.yaml"}, repo))
    assert read["content"].count(version) == 2
    assert "'@scope/password-field': '>=0.2.2 <1.0.0'" in read["content"]
    assert "password-lite: ^0.2.2" in read["content"]
    assert "<redacted>" not in read["content"]

    found = json.loads(_llm_tool_run("search_files", {"path": "pnpm-lock.yaml", "pattern": r"0\.2\.2"}, repo))
    assert any(version in match for match in found["matches"])

    ordinary = json.loads(_llm_tool_run("read_file", {"path": "config.yaml"}, repo))
    assert "password: <redacted>" in ordinary["content"]
    assert "abc123" not in ordinary["content"]


def test_pnpm_lockfile_still_masks_password_fields_outside_dependency_sections():
    text = (
        "snapshots:\n"
        "  package@1.0.0:\n"
        "    dependencies:\n"
        "      '@scope/password-field': 0.2.2(react@19.3.1)\n"
        "    password: placeholder\n"
    )

    redacted = _redact_secret_text(text, pnpm_lockfile=True)

    assert "'@scope/password-field': 0.2.2(react@19.3.1)" in redacted
    assert "password: <redacted>" in redacted
    assert "placeholder" not in redacted
    assert _redact_secret_text("password: placeholder") == "password: <redacted>"


def test_pnpm_lockfile_dependency_comments_are_not_exempted_from_redaction():
    text = 'snapshots:\n  package@1.0.0:\n    dependencies:\n      react: 19.0.0 # password="abc123"\n'

    redacted = _redact_secret_text(text, pnpm_lockfile=True)

    assert "react: 19.0.0" in redacted
    assert 'password="<redacted>"' in redacted
    assert "abc123" not in redacted


def test_yaml_empty_field_does_not_consume_next_quoted_password_key():
    assert _redact_secret_text('empty:\n"password": "abc123"\n') == 'empty:\n"password": "<redacted>"\n'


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


def test_quoted_secret_before_equality_comparison_is_redacted():
    assert _redact_secret_text('password = "abc123"==other', source_file=True) == 'password = "<redacted>"==other'
    assert _redact_secret_text('password = "abc123" == other', source_file=True) == 'password = "<redacted>" == other'
