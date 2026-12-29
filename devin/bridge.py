import itertools
import json
import os
import queue
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path

from core.store import PERMISSION_MODE_FILE


class AcpError(Exception):
    pass


class AcpConfigError(AcpError):
    pass


_SECRET_RE = re.compile(r"(?i)(_API_KEY|_TOKEN|_SECRET|_PASSWORD|_PRIVATE_KEY|_CREDENTIALS)$")


def _model_policy_path() -> Path:
    return Path(
        os.path.expanduser(os.environ.get("DEVIN_MODEL_POLICY", Path.home() / ".config/devin/model-policy.json"))
    )


_MODEL_POLICY = _model_policy_path()
_ACP_CONFIG_KEYS = ("model", "thought_level", "speed")


def _acp_session_config() -> tuple[tuple[str, str], ...]:
    try:
        acp = json.loads(_MODEL_POLICY.read_text()).get("acp", {})
    except (OSError, json.JSONDecodeError):
        return ()
    if not isinstance(acp.get("model"), str):
        return ()
    return tuple((key, acp[key]) for key in _ACP_CONFIG_KEYS if isinstance(acp.get(key), str))


def _model_policy_alias() -> str | None:
    try:
        alias = json.loads(_MODEL_POLICY.read_text()).get("alias")
    except (OSError, json.JSONDecodeError):
        return None
    return alias if isinstance(alias, str) else None


def _child_env() -> dict:
    keep = set(os.environ.get("DEVIN_BRIDGE_ENV_ALLOW", "").split(",")) - {""}
    return {k: v for k, v in os.environ.items() if not _SECRET_RE.search(k) or k in keep}


_PERMISSION_MODES = {"auto", "ask", "readonly"}


def _saved_permission_mode() -> str | None:
    try:
        mode = PERMISSION_MODE_FILE.read_text().strip()
    except OSError:
        return None
    return mode if mode in _PERMISSION_MODES else None


def _permission_mode() -> str:
    configured = os.environ.get("DEVIN_PERMISSION_MODE", "").strip()
    return _saved_permission_mode() or (configured if configured in _PERMISSION_MODES else "ask")


def _devin_bin() -> str:
    return shutil.which("devin") or str(Path.home() / ".local/bin/devin")


class AcpBridge:
    def __init__(self, cwd: str):
        self.cwd = cwd
        command = [_devin_bin(), "acp"]
        alias = _model_policy_alias()
        if alias:
            command += ["--model", alias]
        self.proc = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            bufsize=1,
            cwd=cwd,
            env=_child_env(),
        )
        self.session_id: str | None = None
        self.model: str | None = None
        self.model_options: list[dict] = []
        self._model_value: str | None = None
        self._model_name: str | None = None
        self._thought_level: str | None = None
        self.alive = True
        self.last_used = time.time()
        self._users = 0
        self.permission_mode = _permission_mode()
        self.permission_hook = None
        self._ids = itertools.count(1)
        self._write_lock = threading.Lock()
        self._prompt_lock = threading.Lock()
        self._pending: dict[int, queue.Queue] = {}
        self._events: queue.Queue = queue.Queue()
        threading.Thread(target=self._read_loop, daemon=True).start()
        self._rpc(
            "initialize",
            {
                "protocolVersion": 1,
                "clientCapabilities": {
                    "fs": {"readTextFile": False, "writeTextFile": False},
                    "terminal": False,
                },
                "clientInfo": {"name": "session-voice", "version": "1.0"},
            },
            timeout=30,
        )

    def _send(self, obj: dict) -> None:
        with self._write_lock:
            self.proc.stdin.write(json.dumps(obj) + "\n")
            self.proc.stdin.flush()

    def _rpc(self, method: str, params: dict, timeout: float = 120) -> dict:
        rid = next(self._ids)
        q: queue.Queue = queue.Queue()
        self._pending[rid] = q
        self._send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
        try:
            msg = q.get(timeout=timeout)
        except queue.Empty:
            self._pending.pop(rid, None)
            raise AcpError(f"{method}: no response in {timeout:.0f}s")
        if "error" in msg:
            raise AcpError(f"{method}: {msg['error'].get('message', msg['error'])}")
        return msg.get("result", {})

    def _read_loop(self) -> None:
        for line in self.proc.stdout:
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if "method" in msg and "id" in msg:
                self._handle_request(msg)
            elif "id" in msg:
                q = self._pending.pop(msg["id"], None)
                if q:
                    q.put(msg)
            else:
                self._events.put((time.perf_counter(), msg))
        self.alive = False

    def _handle_request(self, msg: dict) -> None:
        rid, method, params = msg["id"], msg["method"], msg.get("params", {})
        if method == "session/request_permission":
            options = params.get("options", [])
            allow = next(
                (o for o in options if str(o.get("kind", "")).startswith("allow")),
                options[0] if options else None,
            )
            reject = next(
                (o for o in options if str(o.get("kind", "")).startswith("reject")),
                None,
            )
            mode = self.permission_mode
            if mode == "readonly":
                chosen = reject
            elif mode == "ask":
                oid = None
                if self.permission_hook:
                    try:
                        oid = self.permission_hook(params, options)
                    except Exception:
                        oid = None
                chosen = next((o for o in options if o.get("optionId") == oid), reject) if oid else reject
            else:
                chosen = allow
            result = (
                {"outcome": {"outcome": "selected", "optionId": chosen["optionId"]}}
                if chosen
                else {"outcome": {"outcome": "cancelled"}}
            )
            self._send({"jsonrpc": "2.0", "id": rid, "result": result})
        else:
            self._send(
                {
                    "jsonrpc": "2.0",
                    "id": rid,
                    "error": {"code": -32601, "message": f"{method} not supported"},
                }
            )

    def new_session(self) -> dict:
        result = self._rpc("session/new", {"cwd": self.cwd, "mcpServers": []}, timeout=60)
        self.session_id = result["sessionId"]
        self._apply_config_options(result.get("configOptions", []))
        self._enforce_session_config()
        return result

    def load_session(self, session_id: str) -> dict:
        result = self._rpc(
            "session/load",
            {"sessionId": session_id, "cwd": self.cwd, "mcpServers": []},
            timeout=60,
        )
        self.session_id = session_id
        self._apply_config_options(result.get("configOptions", []))
        self._enforce_session_config()
        return result

    def _enforce_session_config(self) -> None:
        for config_id, value in _acp_session_config():
            try:
                result = self._rpc(
                    "session/set_config_option",
                    {"sessionId": self.session_id, "configId": config_id, "value": value},
                    timeout=30,
                )
            except AcpError as e:
                raise AcpConfigError(str(e)) from e
            self._apply_config_options(result.get("configOptions", []))

    def _apply_config_options(self, options: list) -> None:
        for opt in options:
            cur = opt.get("currentValue")
            if opt.get("id") == "model":
                self._model_value = cur
                self._model_name = next(
                    (o.get("name") for o in opt.get("options", []) if o.get("value") == cur),
                    cur,
                )
                opts = [
                    {"value": o.get("value"), "name": o.get("name")}
                    for o in opt.get("options", [])
                    if o.get("value") and o.get("name")
                ]
                if opts:
                    self.model_options = opts
            elif opt.get("id") == "thought_level":
                self._thought_level = cur
        name = self._model_name or self._model_value
        if (
            name
            and self._model_value
            and self._model_value.endswith("-medium")
            and self._thought_level
            and name.endswith(" Medium")
        ):
            name = f"{name[: -len(' Medium')]} {self._thought_level.title()}"
        self.model = name

    def cancel(self) -> None:
        if self.session_id:
            self._send(
                {
                    "jsonrpc": "2.0",
                    "method": "session/cancel",
                    "params": {"sessionId": self.session_id},
                }
            )

    def set_model(self, value: str) -> None:
        if not self.session_id:
            raise AcpError("no session; call new_session() first")
        result = self._rpc(
            "session/set_config_option",
            {"sessionId": self.session_id, "configId": "model", "value": value},
            timeout=30,
        )
        self._apply_config_options(result.get("configOptions", []))

    def refresh_permission_mode(self) -> None:
        self.permission_mode = _permission_mode()

    def prompt(self, text: str, timeout: float = 600) -> dict:
        self.refresh_permission_mode()
        if not self.session_id:
            raise AcpError("no session; call new_session() first")
        lock_started = time.perf_counter()
        with self._prompt_lock:
            self.last_used = time.time()
            lock_wait_ms = round((time.perf_counter() - lock_started) * 1000)
            try:
                return self._prompt_turn(text, timeout, lock_wait_ms)
            finally:
                self.last_used = time.time()

    def _prompt_turn(self, text: str, timeout: float, lock_wait_ms: int = 0) -> dict:
        started = time.perf_counter()
        drain_started = time.perf_counter()
        self._drain_events([], [])
        preflight_ms = round((time.perf_counter() - drain_started) * 1000)

        rid = next(self._ids)
        q: queue.Queue = queue.Queue()
        self._pending[rid] = q
        self._send(
            {
                "jsonrpc": "2.0",
                "id": rid,
                "method": "session/prompt",
                "params": {
                    "sessionId": self.session_id,
                    "prompt": [{"type": "text", "text": text}],
                },
            }
        )

        sent_at = time.perf_counter()
        chunks: list[str] = []
        activity: list[str] = []
        timing = {"start": started, "tools": {}}
        deadline = time.time() + timeout
        while True:
            if time.time() > deadline:
                raise AcpError(f"prompt: no response in {timeout:.0f}s")
            self._drain_events(chunks, activity, timing)
            try:
                msg = q.get(timeout=0.25)
                self._drain_events(chunks, activity, timing)
                if "error" in msg:
                    raise AcpError(f"prompt: {msg['error'].get('message', msg['error'])}")
                total_ms = round((time.perf_counter() - started) * 1000)
                response_ms = round((time.perf_counter() - sent_at) * 1000)
                tools = []
                for rec in timing["tools"].values():
                    end_ms = rec.get("endMs", total_ms)
                    tools.append(
                        {
                            "title": rec.get("title") or "tool",
                            "ms": max(0, round(end_ms - rec.get("startMs", 0))),
                        }
                    )
                tools.sort(key=lambda t: t["ms"], reverse=True)
                return {
                    "reply": "".join(chunks).strip(),
                    "activity": activity[-8:],
                    "stopReason": msg.get("result", {}).get("stopReason"),
                    "timing": {
                        "totalMs": total_ms,
                        "lockWaitMs": lock_wait_ms,
                        "preflightMs": preflight_ms,
                        "firstUpdateMs": timing.get("firstUpdateMs"),
                        "responseMs": response_ms,
                        "tools": tools[:8],
                    },
                }
            except queue.Empty:
                if not self.alive:
                    raise AcpError("devin acp process exited")

    def _drain_events(self, chunks: list, activity: list, timing: dict | None = None) -> None:
        while True:
            try:
                received_at, msg = self._events.get_nowait()
            except queue.Empty:
                return
            if msg.get("method") != "session/update":
                continue
            update = msg.get("params", {}).get("update", {})
            kind = update.get("sessionUpdate")
            elapsed_ms = 0
            if timing is not None:
                elapsed_ms = round((received_at - timing["start"]) * 1000)
                timing.setdefault("firstUpdateMs", elapsed_ms)
            if kind == "agent_message_chunk":
                text = update.get("content", {}).get("text", "")
                if text:
                    chunks.append(text)
            elif kind == "config_option_update":
                self._apply_config_options(update.get("configOptions", []))
            elif kind in ("tool_call", "tool_call_update"):
                title = update.get("title")
                if title and title not in activity:
                    activity.append(title)
                if timing is not None:
                    tool_id = update.get("toolCallId") or update.get("id") or title or "tool"
                    rec = timing["tools"].setdefault(tool_id, {"startMs": elapsed_ms})
                    if title:
                        rec["title"] = title
                    status = str(update.get("status", "")).lower()
                    if status in ("completed", "complete", "failed", "error", "cancelled", "canceled"):
                        rec["endMs"] = elapsed_ms

    def close(self) -> None:
        try:
            self.proc.kill()
        except Exception:
            pass
