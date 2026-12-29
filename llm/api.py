import ast
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import httpx
from fastapi import APIRouter, HTTPException

from core.models import ChatIn, LlmChatOut, ProviderOut
from core.store import APP_ROOT, OUTBOX_FILE, _repos_root, read_json
from outbox.api import _outbox_enqueue

router = APIRouter()


def llm_providers_list():
    return {
        "openrouter": {
            "base": os.getenv("LLM_BASE_URL", "https://openrouter.ai/api/v1"),
            "key": os.getenv("LLM_API_KEY") or os.getenv("OPENROUTER_API_KEY"),
        },
        "ollama": {
            "base": os.getenv("OLLAMA_BASE_URL", "http://localhost:11434/v1"),
            "key": "ollama",
        },
    }


_FREE_MODELS_TTL = 600
_free_models_cache: tuple[float, list[str]] = (0.0, [])


def _openrouter_free_models() -> list[str]:
    global _free_models_cache
    if time.time() - _free_models_cache[0] < _FREE_MODELS_TTL:
        return _free_models_cache[1]
    base = llm_providers_list()["openrouter"]["base"]
    try:
        r = httpx.get(f"{base}/models", timeout=8)
        data = r.json().get("data", [])
        free = []
        for m in data:
            if not isinstance(m, dict):
                continue
            model = m.get("id")
            if not isinstance(model, str) or "toolcall" in model.lower():
                continue
            pricing = m.get("pricing") or {}
            supported = m.get("supported_parameters") or []
            modality = (m.get("architecture") or {}).get("modality") or ""
            output_modality = modality.split("->", 1)[-1].split("+")
            if (
                pricing.get("prompt") == "0"
                and pricing.get("completion") == "0"
                and "tools" in supported
                and "text" in output_modality
            ):
                free.append(model)
        free.sort(key=lambda model: (model != "openrouter/free", model))
    except Exception:
        free = []
    _free_models_cache = (time.time(), free)
    return free


def openrouter_models():
    env = os.getenv("LLM_MODELS") or os.getenv("LLM_MODEL")
    if env:
        return [m.strip() for m in env.split(",") if m.strip()]
    return _openrouter_free_models() or ["openai/gpt-4o-mini"]


def ollama_models():
    host = llm_providers_list()["ollama"]["base"].removesuffix("/v1")
    try:
        r = httpx.get(f"{host}/api/tags", timeout=2)
        return [m["name"] for m in r.json().get("models", [])]
    except Exception:
        return []


_OLLAMA_CAPS_TTL = 600
_ollama_caps_cache: dict[str, tuple[float, frozenset | None]] = {}


def ollama_capabilities(model: str) -> frozenset | None:
    cached = _ollama_caps_cache.get(model)
    if cached and time.time() - cached[0] < _OLLAMA_CAPS_TTL:
        return cached[1]
    host = llm_providers_list()["ollama"]["base"].removesuffix("/v1")
    try:
        r = httpx.post(f"{host}/api/show", json={"model": model}, timeout=2)
        caps = r.json().get("capabilities")
        result = frozenset(caps) if isinstance(caps, list) else None
    except Exception:
        result = None
    _ollama_caps_cache[model] = (time.time(), result)
    return result


@router.get("/api/llm/providers", response_model=list[ProviderOut])
def llm_providers():
    cfg = llm_providers_list()
    out = [
        {
            "provider": "openrouter",
            "model": m,
            "label": f"OpenRouter: {m}",
            "available": bool(cfg["openrouter"]["key"]),
        }
        for m in openrouter_models()
    ]
    running = ollama_models()
    if running:
        for m in running:
            caps = ollama_capabilities(m)
            tools = caps is None or "tools" in caps
            label = f"Ollama: {m}" if tools else f"Ollama: {m} (no tool calling)"
            out.append({"provider": "ollama", "model": m, "label": label, "available": tools})
    else:
        out.append(
            {
                "provider": "ollama",
                "model": "",
                "label": "Ollama: not running",
                "available": False,
            }
        )
    return out


LLM_TOOL_MAX_ROUNDS = 6
_LLM_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read a file under the workspace root by line range. Returns the requested lines plus total line count; page large files by raising start_line.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Path relative to the working directory"},
                    "start_line": {"type": "integer", "description": "1-based line to start from; default 1"},
                    "max_lines": {"type": "integer", "description": "Lines to return; default 200, max 500"},
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_files",
            "description": "List entries in a directory under the workspace root. Names of directories end with /. Use to browse folders and discover file paths before reading. Returns at most 200 entries.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Directory path relative to the working directory; use . for the working directory itself",
                    }
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_files",
            "description": "Search file contents under the workspace root with a regular expression. Returns matches as path:line: text, at most 100 matches. Use to find where something is defined, used, or mentioned.",
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "Regular expression to search for"},
                    "path": {
                        "type": "string",
                        "description": "Directory or file to search, relative to the working directory; default .",
                    },
                },
                "required": ["pattern"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "outbox_status",
            "description": "Check what happened to instructions handed to the Devin agent. Returns recent outbox items with status (queued, approved, processing, sent, failed), the reply Devin gave, and any error. Use after send_instruction when the user asks what happened.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "send_instruction",
            "description": "Queue a coding instruction for the Devin agent working in a named repository directory. Use for anything beyond a trivial local edit. Delivery needs the user's approval; say it is queued, never that it ran.",
            "parameters": {
                "type": "object",
                "properties": {
                    "session": {"type": "string", "description": "Name of the target repository directory"},
                    "instruction": {"type": "string", "description": "The instruction to run"},
                },
                "required": ["session", "instruction"],
            },
        },
    },
]


def _within_repos_root(path: Path) -> bool:
    root = _repos_root()
    return path == root or root in path.parents


def _llm_tool_path(raw: str, base: Path) -> Path:
    p = Path(raw)
    p = p if p.is_absolute() else base / p
    resolved = p.resolve()
    if not _within_repos_root(resolved):
        raise ValueError(f"path outside workspace root: {raw}")
    return resolved


_SEARCH_SKIP_DIRS = {
    ".git",
    "node_modules",
    "dist",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".cloudflare",
    ".turbo",
    ".wrangler",
    ".playwright-mcp",
}

_SOURCE_FILE_SUFFIXES = {
    ".c",
    ".cc",
    ".cjs",
    ".cpp",
    ".cs",
    ".cts",
    ".go",
    ".h",
    ".hpp",
    ".java",
    ".js",
    ".jsx",
    ".kt",
    ".kts",
    ".mjs",
    ".mts",
    ".php",
    ".py",
    ".pyi",
    ".rb",
    ".rs",
    ".scala",
    ".svelte",
    ".swift",
    ".ts",
    ".tsx",
    ".vue",
}
_SECRET_KEY_PARTS = {
    "key",
    "token",
    "secret",
    "password",
    "passwd",
    "passphrase",
    "credential",
    "credentials",
    "pass",
    "pwd",
    "apikey",
    "privatekey",
}
_SECRET_KEY_SUFFIXES = ("token", "secret", "password", "passwd", "passphrase", "credential", "apikey", "privatekey")
_KEY_VALUE_PREFIX = r"[\"'`]?(?P<key>[A-Za-z_][A-Za-z0-9_.-]*)[\"'`]?\s*(?P<sep>:|=(?!=))\s*"
_KEY_VALUE_PREFIX_RE = re.compile(_KEY_VALUE_PREFIX)
_QUOTED_KEY_VALUE_AHEAD = r"[\"'`][A-Za-z_][A-Za-z0-9_.-]*[\"'`]\s*(?P=sep)(?!=)"
_QUOTED_SECRET_RE = re.compile(
    rf"(?P<prefix>{_KEY_VALUE_PREFIX})"
    rf"(?!{_QUOTED_KEY_VALUE_AHEAD})"
    r"(?P<quote>[\"'`])(?P<value>[\s\S]*?)(?P=quote)"
)
_SINGLE_LINE_BACKTICK_QUOTED_SECRET_RE = re.compile(
    rf"(?P<prefix>{_KEY_VALUE_PREFIX})"
    rf"(?!{_QUOTED_KEY_VALUE_AHEAD})"
    r"(?:(?P<quote>[\"'])(?P<value>[\s\S]*?)(?P=quote)|(?P<backtick>`)(?P<backtick_value>[^\n`]*?)(?P=backtick))"
)
_UNQUOTED_VALUE_PATTERN = r"(?P<value>[^\s,;]+)(?=\s|$|,|;)"
_UNQUOTED_SECRET_RE = re.compile(
    rf"(?P<prefix>{_KEY_VALUE_PREFIX})"
    rf"(?![\"'`\s])(?![^\s,;]+:(?:\s|$)){_UNQUOTED_VALUE_PATTERN}"
)
_KEY_VALUE_EQUALS_PREFIX = r"[\"'`]?(?P<key>[A-Za-z_][A-Za-z0-9_.-]*)[\"'`]?\s*=(?!=)\s*"
_UNQUOTED_SHELL_ASSIGNMENT_SECRET_RE = re.compile(
    rf"(?P<prefix>{_KEY_VALUE_EQUALS_PREFIX})"
    rf"(?![\"'`\s]){_UNQUOTED_VALUE_PATTERN}"
)
_ENV_ASSIGNMENT_RE = re.compile(r"^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=")
_SHELL_FILE_SUFFIXES = {".sh", ".bash", ".zsh", ".ksh"}
_BACKTICK_STRING_FILE_SUFFIXES = {
    ".cjs",
    ".cts",
    ".go",
    ".js",
    ".jsx",
    ".mjs",
    ".mts",
    ".svelte",
    ".ts",
    ".tsx",
    ".vue",
}
_SHELL_EXPANSION_RE = re.compile(r"^\$(?:\(|\{[A-Za-z_][^}]*\}|[A-Za-z_][A-Za-z0-9_]*)")
_SHELL_PARAMETER_NAME_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_SHELL_VALUE_OPERATORS = (":-", ":=", ":+", "-", "=", "+")
_SHELL_PLACEHOLDER_RE = re.compile(r"__SESSION_VOICE_SHELL_EXPANSION_(\d+)__")
_DEPENDENCY_MAP_KEYS = {"dependencies", "devDependencies", "optionalDependencies", "peerDependencies"}
_PNPM_PACKAGE_NAME_RE = re.compile(r"(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*\Z")
_CLOSING_DELIMITERS = {"}": "{", "]": "[", ")": "("}
_OPENING_DELIMITERS = {"{": "}", "[": "]", "(": ")"}
_QUOTE_CHARS = "\"'`"
_SHELL_WORD_BREAK_CHARS = set(";&|()<>")


def _is_env_file(path: Path) -> bool:
    name = path.name.lower()
    return name == ".env" or name.startswith(".env.") or name.endswith(".env")


def _is_source_file(path: Path) -> bool:
    return path.suffix.lower() in _SOURCE_FILE_SUFFIXES


def _is_shell_file(path: Path) -> bool:
    return path.suffix.lower() in _SHELL_FILE_SUFFIXES


def _uses_backtick_strings(path: Path) -> bool:
    return path.suffix.lower() in _BACKTICK_STRING_FILE_SUFFIXES


def _is_pnpm_lockfile(path: Path) -> bool:
    return path.name == "pnpm-lock.yaml"


def _secret_key_name(key: str) -> bool:
    normalized = re.sub(r"[-.]", "_", key)
    normalized = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", normalized)
    parts = [p.lower() for p in normalized.split("_") if p]
    compact = "".join(parts)
    return any(p in _SECRET_KEY_PARTS for p in parts) or any(
        compact.endswith(suffix) for suffix in _SECRET_KEY_SUFFIXES
    )


def _redaction_for(value: str) -> str:
    return "<redacted>" + "\n<redacted>" * value.count("\n")


def _shell_parameter_expansion_end(text: str, start: int) -> int | None:
    depth = 1
    quote = None
    escaped = False
    i = start + 2
    while i < len(text):
        ch = text[i]
        if escaped:
            escaped = False
        elif ch == "\\" and quote != "'":
            escaped = True
        elif quote:
            if ch == quote:
                quote = None
        elif ch in _QUOTE_CHARS:
            quote = ch
        elif text.startswith("$(", i):
            end = _shell_command_substitution_end(text, i)
            if end is not None:
                i = end + 1
                continue
        elif text.startswith("${", i):
            depth += 1
            i += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return None


def _shell_command_substitution_end(text: str, start: int) -> int | None:
    depth = 1
    quote = None
    escaped = False
    i = start + 2
    while i < len(text):
        ch = text[i]
        if escaped:
            escaped = False
        elif ch == "\\" and quote != "'":
            escaped = True
        elif quote:
            if ch == quote:
                quote = None
        elif ch in _QUOTE_CHARS:
            quote = ch
        elif text.startswith("$(", i):
            depth += 1
            i += 1
        elif ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return None


def _shell_word_is_dynamic(word: str) -> bool:
    i = 0
    saw_expansion = False
    while i < len(word):
        ch = word[i]
        if ch in "\"'":
            i += 1
            continue
        if ch.isspace():
            return False
        if word.startswith("${", i):
            end = _shell_parameter_expansion_end(word, i)
            if end is None:
                return False
            saw_expansion = True
            i = end + 1
            continue
        if word.startswith("$(", i):
            end = _shell_command_substitution_end(word, i)
            if end is None:
                return False
            saw_expansion = True
            i = end + 1
            continue
        if ch == "$":
            name = _SHELL_PARAMETER_NAME_RE.match(word, i + 1)
            if not name:
                return False
            saw_expansion = True
            i = name.end()
            continue
        return False
    return saw_expansion


def _shell_word_prefix_before(text: str, position: int) -> str:
    line_start = text.rfind("\n", 0, position) + 1
    word_start = line_start
    quote = None
    escaped = False
    for i in range(line_start, position):
        ch = text[i]
        if escaped:
            escaped = False
        elif ch == "\\" and quote != "'":
            escaped = True
        elif quote:
            if ch == quote:
                quote = None
        elif ch in _QUOTE_CHARS:
            quote = ch
        elif ch.isspace() or ch in _SHELL_WORD_BREAK_CHARS:
            word_start = i + 1
    return text[word_start:position]


def _secret_key_context_before(text: str, position: int) -> bool:
    word_prefix = _shell_word_prefix_before(text, position)
    return any(_secret_key_name(match.group("key")) for match in _KEY_VALUE_PREFIX_RE.finditer(word_prefix))


def _redact_shell_expansion(expansion: str, secret_context: bool = False) -> str:
    body = expansion[2:-1]
    name_match = _SHELL_PARAMETER_NAME_RE.match(body)
    if name_match:
        name = name_match.group(0)
        rest = body[name_match.end() :]
        operator = next((op for op in _SHELL_VALUE_OPERATORS if rest.startswith(op)), None)
        if operator:
            sensitive = secret_context or _secret_key_name(name)
            word = rest[len(operator) :]
            if word and sensitive and not _shell_word_is_dynamic(word):
                redacted_word = _redaction_for(word)
            else:
                redacted_word = _redact_shell_default_words(word, sensitive)
                redacted_word = _redact_shell_default_literals(redacted_word)
            return "${" + name + operator + redacted_word + "}"
    return "${" + _redact_shell_default_words(body, secret_context) + "}"


def _redact_shell_default_words(text: str, secret_context: bool = False) -> str:
    out = []
    i = 0
    while i < len(text):
        start = text.find("${", i)
        if start < 0:
            out.append(text[i:])
            break
        end = _shell_parameter_expansion_end(text, start)
        if end is None:
            out.append(text[i:])
            break
        out.append(text[i:start])
        expansion_context = secret_context or _secret_key_context_before(text, start)
        out.append(_redact_shell_expansion(text[start : end + 1], expansion_context))
        i = end + 1
    return "".join(out)


def _shell_parameter_spans(text: str) -> list[tuple[int, int]]:
    spans = []
    i = 0
    while i < len(text):
        start = text.find("${", i)
        if start < 0:
            break
        end = _shell_parameter_expansion_end(text, start)
        if end is None:
            break
        spans.append((start, end + 1))
        i = end + 1
    return spans


def _within_spans(position: int, spans: list[tuple[int, int]]) -> bool:
    return any(start <= position < end for start, end in spans)


def _substitute_secret_matches(
    pattern,
    replacement,
    text: str,
    shell_file: bool,
    protected_spans: list[tuple[int, int]] | None = None,
) -> str:
    spans = list(protected_spans or [])
    if shell_file:
        spans.extend(_shell_parameter_spans(text))
    if not spans:
        return pattern.sub(replacement, text)

    def replace(match: re.Match) -> str:
        if _within_spans(match.start(), spans):
            return match.group(0)
        return replacement(match)

    return pattern.sub(replace, text)


def _redact_quoted_secret(match: re.Match, shell_file: bool = False) -> str:
    if not _secret_key_name(match.group("key")):
        return match.group(0)
    groups = match.groupdict()
    quote = groups.get("quote") or groups.get("backtick") or ""
    value = groups.get("value")
    if value is None:
        value = groups.get("backtick_value") or ""
    if shell_file and quote == "`":
        return match.group(0)
    if shell_file and quote != "'" and _SHELL_EXPANSION_RE.match(value.lstrip()):
        redacted_value = _redact_shell_default_words(value, secret_context=True)
        if redacted_value == value:
            return match.group(0)
        return f"{match.group('prefix')}{quote}{redacted_value}{quote}"
    return f"{match.group('prefix')}{quote}{_redaction_for(value)}{quote}"


def _scan_prefix_syntax(prefix: str) -> tuple[list[str], str | None]:
    stack: list[str] = []
    quote = None
    escaped = False
    for ch in prefix:
        if escaped:
            escaped = False
            continue
        if ch == "\\":
            escaped = True
            continue
        if quote:
            if ch == quote:
                quote = None
            continue
        if ch in _QUOTE_CHARS:
            quote = ch
            continue
        if ch in _CLOSING_DELIMITERS.values():
            stack.append(ch)
            continue
        if ch in _CLOSING_DELIMITERS and stack and stack[-1] == _CLOSING_DELIMITERS[ch]:
            stack.pop()
    return stack, quote


def _split_trailing_syntax(match: re.Match, preserve_quote: bool = False) -> tuple[str, str]:
    value = match.group("value")
    line_start = match.string.rfind("\n", 0, match.start("value")) + 1
    stack, quote = _scan_prefix_syntax(match.string[line_start : match.start("value")])
    trailing_quote = ""
    if preserve_quote and quote and value.endswith(quote):
        trailing_quote = quote
        value = value[:-1]

    closer_start = len(value)
    while closer_start > 0 and value[closer_start - 1] in _CLOSING_DELIMITERS:
        closer_start -= 1
    closers = value[closer_start:]
    expected = "".join(_OPENING_DELIMITERS[opener] for opener in reversed(stack))
    if closers and closers == expected[: len(closers)]:
        return value[:closer_start], closers + trailing_quote
    return value, trailing_quote


def _is_code_expression(value: str) -> bool:
    try:
        tree = ast.parse(value, mode="eval")
    except (SyntaxError, ValueError):
        return False
    return any(isinstance(node, (ast.Call, ast.Subscript)) for node in ast.walk(tree))


def _split_yaml_mapping_line(line: str) -> tuple[int, str, str] | None:
    indent = len(line) - len(line.lstrip(" "))
    body = line[indent:]
    if not body or body.startswith("#"):
        return None
    if body[0] in "\"'":
        quote = body[0]
        end = body.find(quote, 1)
        if end < 0 or end + 1 >= len(body) or body[end + 1] != ":":
            return None
        key = body[1:end]
        rest = body[end + 2 :].strip()
    else:
        key, sep, rest = body.partition(":")
        if not sep:
            return None
        key = key.strip()
        rest = rest.strip()
    if not key:
        return None
    return indent, key, rest


def _pnpm_dependency_line_spans(text: str) -> list[tuple[int, int]]:
    spans = []
    stack: list[tuple[int, str]] = []
    offset = 0
    for line in text.splitlines(keepends=True):
        content = line.rstrip("\r\n")
        parsed = _split_yaml_mapping_line(content)
        if parsed:
            indent, key, rest = parsed
            while stack and indent <= stack[-1][0]:
                stack.pop()
            if stack and stack[-1][1] in _DEPENDENCY_MAP_KEYS and indent > stack[-1][0]:
                value = rest.split(" #", 1)[0].rstrip()
                if value and _PNPM_PACKAGE_NAME_RE.fullmatch(key):
                    key_end = content.find(":", indent) + 1
                    value_start = content.find(value, key_end)
                    value_end = value_start + len(value) if value_start >= 0 else len(content)
                    spans.append((offset, offset + value_end))
            if not rest or rest.startswith("#"):
                stack.append((indent, key))
        offset += len(line)
    return spans


def _redact_unquoted_secret(match: re.Match, shell_file: bool = False) -> str:
    if not _secret_key_name(match.group("key")):
        return match.group(0)
    value, trailing = _split_trailing_syntax(match, preserve_quote=shell_file)
    if shell_file and _SHELL_EXPANSION_RE.match(value):
        redacted_value = _redact_shell_default_words(value, secret_context=True)
        return f"{match.group('prefix')}{redacted_value}{trailing}"
    if _is_code_expression(value):
        return f"{match.group('prefix')}{value}{trailing}"
    return f"{match.group('prefix')}<redacted>{trailing}"


def _redact_shell_default_literals(text: str) -> str:
    text = _substitute_secret_matches(
        _SINGLE_LINE_BACKTICK_QUOTED_SECRET_RE,
        lambda match: _redact_quoted_secret(match, shell_file=True),
        text,
        shell_file=True,
    )
    text = _substitute_secret_matches(
        _UNQUOTED_SHELL_ASSIGNMENT_SECRET_RE,
        lambda match: _redact_unquoted_secret(match, shell_file=True),
        text,
        shell_file=True,
    )
    return _substitute_secret_matches(
        _UNQUOTED_SECRET_RE,
        lambda match: _redact_unquoted_secret(match, shell_file=True),
        text,
        shell_file=True,
    )


def _redact_secret_text(
    text: str,
    env_file: bool = False,
    source_file: bool = False,
    shell_file: bool = False,
    backtick_strings: bool | None = None,
    pnpm_lockfile: bool = False,
) -> str:
    lines = []
    in_private_key = False
    for line in text.splitlines():
        if "-----BEGIN " in line and "PRIVATE KEY-----" in line:
            in_private_key = True
            lines.append("<redacted private key>")
            continue
        if in_private_key:
            lines.append("<redacted private key>")
            if "-----END " in line and "PRIVATE KEY-----" in line:
                in_private_key = False
            continue
        if env_file and _ENV_ASSIGNMENT_RE.match(line):
            key, sep, _value = line.partition("=")
            line = f"{key}{sep}<redacted>"
        lines.append(line)
    redacted = "\n".join(lines)
    if text.endswith(("\n", "\r")):
        redacted += "\n"
    if shell_file:
        redacted = _redact_shell_default_words(redacted)
    if backtick_strings is None:
        backtick_strings = False
    quoted_re = _QUOTED_SECRET_RE if backtick_strings else _SINGLE_LINE_BACKTICK_QUOTED_SECRET_RE
    dependency_spans = _pnpm_dependency_line_spans(redacted) if pnpm_lockfile else None
    redacted = _substitute_secret_matches(
        quoted_re,
        lambda match: _redact_quoted_secret(match, shell_file),
        redacted,
        shell_file,
        dependency_spans,
    )
    if source_file:
        return redacted
    dependency_spans = _pnpm_dependency_line_spans(redacted) if pnpm_lockfile else None
    if shell_file:
        redacted = _substitute_secret_matches(
            _UNQUOTED_SHELL_ASSIGNMENT_SECRET_RE,
            lambda match: _redact_unquoted_secret(match, shell_file=True),
            redacted,
            shell_file=True,
        )
    return _substitute_secret_matches(
        _UNQUOTED_SECRET_RE,
        lambda match: _redact_unquoted_secret(match, shell_file),
        redacted,
        shell_file,
        dependency_spans,
    )


def _iter_search_files(root: Path):
    if root.is_file():
        yield root
        return
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SEARCH_SKIP_DIRS]
        for fn in filenames:
            yield Path(dirpath) / fn


def _search_files_local(root: Path, pattern: str) -> str:
    try:
        rx = re.compile(pattern)
    except re.error as e:
        return json.dumps({"error": f"bad regex: {e}"})
    matches: list[str] = []
    truncated = False
    for fp in _iter_search_files(root):
        try:
            resolved = fp.resolve()
        except (OSError, RuntimeError):
            continue
        if not _within_repos_root(resolved):
            continue
        try:
            if resolved.stat().st_size > 512_000:
                continue
            text = _redact_secret_text(
                resolved.read_text(),
                env_file=_is_env_file(resolved) or _is_env_file(fp),
                source_file=_is_source_file(resolved) or _is_source_file(fp),
                shell_file=_is_shell_file(resolved) or _is_shell_file(fp),
                backtick_strings=_uses_backtick_strings(resolved) or _uses_backtick_strings(fp),
                pnpm_lockfile=_is_pnpm_lockfile(resolved) or _is_pnpm_lockfile(fp),
            )
        except (OSError, UnicodeDecodeError):
            continue
        per_file = 0
        for i, line in enumerate(text.splitlines(), 1):
            if rx.search(line):
                matches.append(f"{fp.relative_to(_repos_root())}:{i}: {line.strip()[:200]}")
                per_file += 1
            if per_file >= 5 or len(matches) >= 100:
                break
        if len(matches) >= 100:
            truncated = True
            break
    return json.dumps({"matches": matches, "truncated": truncated})


_SEARCH_TIMEOUT_SECONDS = float(os.getenv("LLM_SEARCH_TIMEOUT_SECONDS", "5"))
_SEARCH_MAX_PATTERN_CHARS = 512
_SEARCH_WORKER = (
    "import sys;"
    f"sys.path.insert(0, {str(APP_ROOT)!r});"
    "from pathlib import Path;"
    "from llm.api import _search_files_local;"
    "print(_search_files_local(Path(sys.argv[1]), sys.argv[2]))"
)


def _search_files(root: Path, pattern: str) -> str:
    if len(pattern) > _SEARCH_MAX_PATTERN_CHARS:
        return json.dumps({"error": "regex pattern too long"})
    try:
        proc = subprocess.run(
            [sys.executable, "-c", _SEARCH_WORKER, str(root), pattern],
            cwd=APP_ROOT,
            capture_output=True,
            text=True,
            timeout=_SEARCH_TIMEOUT_SECONDS,
        )
    except subprocess.TimeoutExpired:
        return json.dumps({"error": f"search timed out after {_SEARCH_TIMEOUT_SECONDS:.0f}s"})
    except OSError as e:
        return json.dumps({"error": f"search worker failed: {e}"})
    if proc.returncode != 0 or not proc.stdout.strip():
        err_lines = [line for line in proc.stderr.splitlines() if line.strip()]
        tail = err_lines[-1] if err_lines else f"exit {proc.returncode}"
        return json.dumps({"error": f"search worker failed: {tail}"})
    return proc.stdout.strip()


def _llm_tool_run(name: str, args: dict, base: Path) -> str:
    if name == "read_file":
        p = _llm_tool_path(str(args.get("path", "")), base)
        if not p.is_file():
            return json.dumps({"error": f"not a file: {args.get('path')}"})
        try:
            raw_path = Path(str(args.get("path", "")))
            lines = _redact_secret_text(
                p.read_text(),
                env_file=_is_env_file(p) or _is_env_file(raw_path),
                source_file=_is_source_file(p) or _is_source_file(raw_path),
                shell_file=_is_shell_file(p) or _is_shell_file(raw_path),
                backtick_strings=_uses_backtick_strings(p) or _uses_backtick_strings(raw_path),
                pnpm_lockfile=_is_pnpm_lockfile(p) or _is_pnpm_lockfile(raw_path),
            ).splitlines()
        except UnicodeDecodeError:
            return json.dumps({"error": f"binary or unreadable file: {args.get('path')}"})
        start = max(1, int(args.get("start_line") or 1))
        limit = min(500, max(1, int(args.get("max_lines") or 200)))
        chunk = lines[start - 1 : start - 1 + limit]
        return json.dumps(
            {
                "path": str(p),
                "start_line": start,
                "returned_lines": len(chunk),
                "total_lines": len(lines),
                "more": start - 1 + limit < len(lines),
                "content": "\n".join(chunk),
            }
        )
    if name == "search_files":
        p = _llm_tool_path(str(args.get("path") or "."), base)
        if not p.exists():
            return json.dumps({"error": f"no such path: {args.get('path')}"})
        return _search_files(p, str(args.get("pattern", "")))
    if name == "list_files":
        p = _llm_tool_path(str(args.get("path") or "."), base)
        if not p.is_dir():
            return json.dumps({"error": f"not a directory: {args.get('path')}"})
        entries = sorted(e.name + ("/" if e.is_dir() else "") for e in p.iterdir())
        return json.dumps({"path": str(p), "entries": entries[:200], "truncated": len(entries) > 200})
    if name == "outbox_status":
        items = read_json(OUTBOX_FILE, [])[-10:]
        return json.dumps(
            {
                "items": [
                    {
                        k: i.get(k)
                        for k in ("id", "session", "instruction", "status", "sentTo", "sentAt", "reply", "error")
                    }
                    for i in items
                ]
            }
        )
    if name == "send_instruction":
        session = str(args.get("session", "")).strip()
        instruction = str(args.get("instruction", "")).strip()
        if not session or not instruction:
            return json.dumps({"error": "session and instruction required"})
        try:
            item = _outbox_enqueue(session, instruction)
        except HTTPException as e:
            if e.status_code == 409:
                return json.dumps(
                    {
                        "error": "duplicate rejected: identical instruction already sent or in flight recently; do not re-send it"
                    }
                )
            raise
        return json.dumps({"queued": item["id"], "session": session, "note": "queued; runs after user approval"})
    return json.dumps({"error": f"unknown tool {name}"})


def _ollama_tool_loop(cfg: dict, model: str, msgs: list[dict], base: Path) -> tuple[str, list[str]]:
    host = cfg["base"].removesuffix("/v1")
    actions: list[str] = []
    for _ in range(LLM_TOOL_MAX_ROUNDS):
        r = httpx.post(
            f"{host}/api/chat",
            json={
                "model": model,
                "stream": False,
                "think": False,
                "messages": msgs,
                "tools": _LLM_TOOLS,
            },
            timeout=120,
        )
        if r.status_code != 200:
            raise HTTPException(status_code=502, detail=r.text[:500])
        try:
            msg = r.json()["message"]
        except (ValueError, KeyError, IndexError, TypeError):
            raise HTTPException(status_code=502, detail=f"malformed ollama response: {r.text[:300]}")
        calls = msg.get("tool_calls") or []
        if not calls:
            return (msg.get("content") or "").strip(), actions
        msgs.append({"role": "assistant", "content": msg.get("content") or "", "tool_calls": calls})
        for call in calls:
            fn = call.get("function", {})
            name = fn.get("name", "?")
            raw_args = fn.get("arguments")
            if isinstance(raw_args, str):
                try:
                    args = json.loads(raw_args or "{}")
                except json.JSONDecodeError:
                    args = {}
            else:
                args = raw_args or {}
            try:
                result = _llm_tool_run(name, args, base)
            except Exception as e:
                result = json.dumps({"error": str(e)[:300]})
            actions.append(name)
            msgs.append({"role": "tool", "tool_name": name, "content": result})
    raise HTTPException(status_code=502, detail="tool loop exceeded max rounds")


def _llm_tool_loop(cfg: dict, model: str, msgs: list[dict], base: Path) -> tuple[str, list[str]]:
    actions: list[str] = []
    for _ in range(LLM_TOOL_MAX_ROUNDS):
        r = httpx.post(
            f"{cfg['base']}/chat/completions",
            headers={"Authorization": f"Bearer {cfg['key']}"},
            json={"model": model, "temperature": 0.4, "messages": msgs, "tools": _LLM_TOOLS},
            timeout=120,
        )
        if r.status_code != 200:
            raise HTTPException(status_code=502, detail=r.text[:500])
        try:
            msg = r.json()["choices"][0]["message"]
        except (ValueError, KeyError, IndexError, TypeError):
            raise HTTPException(status_code=502, detail=f"malformed openrouter response: {r.text[:300]}")
        calls = msg.get("tool_calls") or []
        if not calls:
            return (msg.get("content") or "").strip(), actions
        msgs.append({k: v for k, v in msg.items() if k in ("role", "content", "tool_calls")})
        for call in calls:
            fn = call.get("function", {})
            name = fn.get("name", "?")
            try:
                args = json.loads(fn.get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            try:
                result = _llm_tool_run(name, args, base)
            except Exception as e:
                result = json.dumps({"error": str(e)[:300]})
            actions.append(name)
            msgs.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": result})
    raise HTTPException(status_code=502, detail="tool loop exceeded max rounds")


@router.post("/api/llm/chat", response_model=LlmChatOut)
def llm_chat(body: ChatIn):
    pid = body.provider or "openrouter"
    cfg = llm_providers_list().get(pid)
    if not cfg:
        raise HTTPException(status_code=400, detail=f"unknown provider {pid!r}")
    if pid == "openrouter":
        model = body.model or openrouter_models()[0]
    else:
        model = body.model or os.getenv("OLLAMA_MODEL") or (ollama_models() or [None])[0]
        if not model:
            raise HTTPException(
                status_code=503,
                detail="ollama not reachable and no OLLAMA_MODEL set",
            )
    if not cfg["key"]:
        raise HTTPException(
            status_code=503,
            detail="no LLM key: set LLM_API_KEY or OPENROUTER_API_KEY",
        )
    msgs = [{"role": "system", "content": body.system}] + body.messages
    if body.tools:
        if not body.cwd:
            raise HTTPException(status_code=400, detail="tools require an explicit repo cwd")
        try:
            base = _llm_tool_path(body.cwd, _repos_root())
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        if pid == "ollama":
            reply, actions = _ollama_tool_loop(cfg, model, msgs, base)
        else:
            reply, actions = _llm_tool_loop(cfg, model, msgs, base)
        return {"reply": reply, "model": model, "actions": actions}
    try:
        if pid == "ollama":
            host = cfg["base"].removesuffix("/v1")
            r = httpx.post(
                f"{host}/api/chat",
                json={
                    "model": model,
                    "stream": False,
                    "think": False,
                    "messages": msgs,
                },
                timeout=120,
            )
        else:
            r = httpx.post(
                f"{cfg['base']}/chat/completions",
                headers={"Authorization": f"Bearer {cfg['key']}"},
                json={
                    "model": model,
                    "temperature": 0.4,
                    "messages": msgs,
                },
                timeout=120,
            )
    except httpx.HTTPError as e:
        raise HTTPException(status_code=502, detail=f"{pid} unreachable: {e}")
    if r.status_code != 200:
        raise HTTPException(status_code=502, detail=r.text[:500])
    try:
        d = r.json()
        content = d["message"]["content"] if pid == "ollama" else d["choices"][0]["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError):
        raise HTTPException(status_code=502, detail=f"malformed {pid} response: {r.text[:300]}")
    return {"reply": content, "model": model}
