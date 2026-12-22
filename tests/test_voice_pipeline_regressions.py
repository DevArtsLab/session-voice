import json

import pytest
from fastapi import HTTPException

import devin.api as devin_api
import llm.api as llm
import outbox.api as outbox


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def json(self):
        return self.payload


def test_openrouter_free_models_require_text_tool_support(monkeypatch):
    payload = {
        "data": [
            {"id": "example/malformed:free", "pricing": None, "supported_parameters": None},
            {
                "id": "google/lyria-4",
                "pricing": {"prompt": "0", "completion": "0"},
                "supported_parameters": ["temperature"],
                "architecture": {"modality": "text+audio->text+audio"},
            },
            {
                "id": "example/text-no-tools:free",
                "pricing": {"prompt": "0", "completion": "0"},
                "supported_parameters": ["temperature"],
                "architecture": {"modality": "text->text"},
            },
            {
                "id": "example/text-tools:free",
                "pricing": {"prompt": "0", "completion": "0"},
                "supported_parameters": ["temperature", "tools"],
                "architecture": {"modality": "text->text"},
            },
            {
                "id": "openrouter/free",
                "pricing": {"prompt": "0", "completion": "0"},
                "supported_parameters": ["tools"],
                "architecture": {"modality": "text+image->text"},
            },
        ]
    }
    monkeypatch.setattr(llm, "_free_models_cache", (0.0, []))
    monkeypatch.setattr(llm.httpx, "get", lambda *args, **kwargs: FakeResponse(payload))

    assert llm._openrouter_free_models() == ["openrouter/free", "example/text-tools:free"]


@pytest.mark.parametrize("cwd", [None, ""])
def test_llm_chat_rejects_tool_loop_without_explicit_cwd(monkeypatch, cwd):
    monkeypatch.setattr(
        llm,
        "llm_providers_list",
        lambda: {"openrouter": {"base": "http://openrouter.test", "key": "key"}},
    )
    body = llm.ChatIn(
        system="system",
        messages=[{"role": "user", "content": "hi"}],
        provider="openrouter",
        model="model",
        tools=True,
        cwd=cwd,
    )

    with pytest.raises(HTTPException) as exc:
        llm.llm_chat(body)

    assert exc.value.status_code == 400
    assert "explicit repo cwd" in exc.value.detail


def test_outbox_rejects_duplicate_without_appending(monkeypatch, tmp_path):
    path = tmp_path / "outbox.json"
    monkeypatch.setattr(outbox, "OUTBOX_FILE", path)
    first = outbox._outbox_enqueue("repo", "fix the flaky test")

    with pytest.raises(HTTPException) as exc:
        outbox._outbox_enqueue("repo", "fix the flaky test")

    assert exc.value.status_code == 409
    items = json.loads(path.read_text())
    assert [item["id"] for item in items] == [first["id"]]


def test_outbox_concurrent_duplicate_enqueue_writes_once(monkeypatch, tmp_path):
    from concurrent.futures import ThreadPoolExecutor

    path = tmp_path / "outbox.json"
    monkeypatch.setattr(outbox, "OUTBOX_FILE", path)

    def enqueue():
        try:
            return outbox._outbox_enqueue("repo", "same instruction")
        except HTTPException as e:
            return e.status_code

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: enqueue(), range(16)))

    assert sum(isinstance(r, dict) for r in results) == 1
    assert results.count(409) == 15
    assert len(json.loads(path.read_text())) == 1


def test_ollama_providers_hide_models_without_tool_support(monkeypatch):
    monkeypatch.setenv("LLM_MODELS", "configured-model")
    monkeypatch.setattr(llm, "_ollama_caps_cache", {})

    class FakeResponse:
        def __init__(self, payload):
            self.payload = payload

        def json(self):
            return self.payload

    def fake_get(*args, **kwargs):
        return FakeResponse({"models": [{"name": "tools-model"}, {"name": "plain-model"}]})

    def fake_post(url, json=None, **kwargs):
        caps = ["completion", "tools"] if json["model"] == "tools-model" else ["completion"]
        return FakeResponse({"capabilities": caps})

    monkeypatch.setattr(llm.httpx, "get", fake_get)
    monkeypatch.setattr(llm.httpx, "post", fake_post)

    providers = {p["model"]: p for p in llm.llm_providers() if p["provider"] == "ollama"}
    assert providers["tools-model"]["available"] is True
    assert providers["plain-model"]["available"] is False
    assert "no tool calling" in providers["plain-model"]["label"]


def test_openrouter_tool_loop_executes_read_only_tool(monkeypatch, tmp_path):
    (tmp_path / "example.txt").write_text("hello")
    monkeypatch.setattr(llm, "_repos_root", lambda: tmp_path)
    calls = []

    class FakeResponse:
        status_code = 200

        def __init__(self, payload):
            self.payload = payload

        def json(self):
            return self.payload

    payloads = [
        {
            "choices": [
                {
                    "message": {
                        "role": "assistant",
                        "content": "",
                        "tool_calls": [
                            {
                                "id": "call-1",
                                "function": {"name": "list_files", "arguments": '{"path":"."}'},
                            }
                        ],
                    }
                }
            ]
        },
        {"choices": [{"message": {"content": "done"}}]},
    ]

    def fake_post(*args, **kwargs):
        calls.append(kwargs["json"])
        return FakeResponse(payloads.pop(0))

    monkeypatch.setattr(llm.httpx, "post", fake_post)

    reply, actions = llm._llm_tool_loop(
        {"base": "http://openrouter.test", "key": "key"},
        "model",
        [{"role": "system", "content": "system"}],
        tmp_path,
    )

    assert (reply, actions) == ("done", ["list_files"])
    tool_messages = [m for m in calls[-1]["messages"] if m.get("role") == "tool"]
    assert tool_messages[0]["tool_call_id"] == "call-1"
    assert "example.txt" in tool_messages[0]["content"]


def test_ollama_tool_loop_executes_read_only_tool(monkeypatch, tmp_path):
    (tmp_path / "example.txt").write_text("hello")
    monkeypatch.setattr(llm, "_repos_root", lambda: tmp_path)
    calls = []

    class FakeResponse:
        status_code = 200

        def __init__(self, payload):
            self.payload = payload

        def json(self):
            return self.payload

    payloads = [
        {
            "message": {
                "content": "",
                "tool_calls": [{"function": {"name": "list_files", "arguments": {"path": "."}}}],
            }
        },
        {"message": {"content": "done"}},
    ]

    def fake_post(*args, **kwargs):
        calls.append(kwargs["json"])
        return FakeResponse(payloads.pop(0))

    monkeypatch.setattr(llm.httpx, "post", fake_post)

    reply, actions = llm._ollama_tool_loop(
        {"base": "http://ollama.test/v1"},
        "model",
        [{"role": "system", "content": "system"}],
        tmp_path,
    )

    assert (reply, actions) == ("done", ["list_files"])
    tool_messages = [m for m in calls[-1]["messages"] if m.get("role") == "tool"]
    assert tool_messages[0]["tool_name"] == "list_files"
    assert "example.txt" in tool_messages[0]["content"]


def test_devin_free_model_discovery_accepts_nested_model_lists(monkeypatch):
    payload = {
        "families": [
            {
                "variants": [
                    {"model_uid": "devin-free", "cost_tier": "free"},
                    {"model_uid": "devin-paid", "cost_tier": "High"},
                ]
            },
            {"models": [{"model_uid": "other-free", "cost_tier": "Free"}]},
        ]
    }

    class Proc:
        stdout = json.dumps(payload)

    monkeypatch.setattr(devin_api, "_free_uids_cache", (0.0, frozenset()))
    monkeypatch.setattr(devin_api.subprocess, "run", lambda *args, **kwargs: Proc())

    assert devin_api._cli_free_uids() == frozenset({"devin-free", "other-free"})
