"""Wire-level integration test: ACPClient against a real fake-agent subprocess.

Exercises the full stdio JSON-RPC loop the generic agents ride on:
initialize → session/new → session/prompt with a streamed session/update,
an agent→client session/request_permission round-trip, and non-JSON stdout
noise (Gemini leaks log lines onto stdout — the client must skip them).
"""

from __future__ import annotations

import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict

import pytest

from integrations.headless.acp_client import ACPClient, ACPTimeoutError


_FAKE_AGENT = r"""
import json
import sys


def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


# Non-JSON stdout noise before the protocol starts (Gemini does this).
print("booting fake agent...", flush=True)

pending_prompt_id = None
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": msg["id"], "result": {
            "protocolVersion": 1,
            "agentCapabilities": {"loadSession": False},
            "authMethods": [],
        }})
    elif method == "session/new":
        send({"jsonrpc": "2.0", "id": msg["id"], "result": {
            "sessionId": "s1",
            "modes": {"currentModeId": "agent",
                      "availableModes": [{"id": "agent"}, {"id": "plan"}]},
        }})
    elif method == "session/prompt":
        sid = msg["params"]["sessionId"]
        pending_prompt_id = msg["id"]
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": sid,
            "update": {"sessionUpdate": "agent_message_chunk",
                       "content": {"type": "text", "text": "working..."}},
        }})
        send({"jsonrpc": "2.0", "id": 999,
              "method": "session/request_permission", "params": {
                  "sessionId": sid,
                  "toolCall": {"toolCallId": "t1", "title": "Edit", "kind": "edit"},
                  "options": [
                      {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
                      {"optionId": "reject", "name": "Reject", "kind": "reject_once"},
                  ]}})
    elif msg.get("id") == 999 and "result" in msg:
        selected = msg["result"]["outcome"].get("optionId")
        send({"jsonrpc": "2.0", "id": pending_prompt_id, "result": {
            "stopReason": "end_turn", "_selected": selected}})
"""


def test_acp_client_full_wire_roundtrip(tmp_path: Path) -> None:
    agent_script = tmp_path / "fake_acp_agent.py"
    agent_script.write_text(_FAKE_AGENT)

    notifications: list[tuple[str, Dict[str, Any]]] = []
    permission_requests: list[Dict[str, Any]] = []

    def on_request(method: str, params: Dict[str, Any]) -> Dict[str, Any]:
        assert method == "session/request_permission"
        permission_requests.append(params)
        return {"outcome": {"outcome": "selected", "optionId": "allow"}}

    client = ACPClient(
        command=[sys.executable, str(agent_script)],
        cwd=str(tmp_path),
        on_notification=lambda m, p: notifications.append((m, p)),
        on_request=on_request,
    )
    client.start()
    try:
        init = client.send_request(
            "initialize",
            {
                "protocolVersion": 1,
                "clientCapabilities": {
                    "fs": {"readTextFile": False, "writeTextFile": False},
                    "terminal": False,
                },
                "clientInfo": {"name": "vicoa", "version": "test"},
            },
            timeout=15.0,
        )
        init.raise_for_error()
        assert init.result is not None and init.result["protocolVersion"] == 1

        new = client.send_request(
            "session/new", {"cwd": str(tmp_path), "mcpServers": []}, timeout=15.0
        )
        new.raise_for_error()
        assert new.result is not None
        session_id = new.result["sessionId"]
        assert new.result["modes"]["currentModeId"] == "agent"

        prompt = client.send_request(
            "session/prompt",
            {"sessionId": session_id, "prompt": [{"type": "text", "text": "hi"}]},
            timeout=15.0,
        )
        prompt.raise_for_error()
        assert prompt.result is not None
        # The fake agent echoes the permission answer back into the prompt
        # result — proves the agent→client request round-trip completed
        # while the prompt request was still pending.
        assert prompt.result["stopReason"] == "end_turn"
        assert prompt.result["_selected"] == "allow"

        assert (
            permission_requests and permission_requests[0]["toolCall"]["kind"] == "edit"
        )
        update_methods = [m for m, _ in notifications]
        assert "session/update" in update_methods
    finally:
        client.stop()


_BUSY_AGENT = r"""
import json
import sys
import time


def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


for line in sys.stdin:
    msg = json.loads(line)
    method = msg.get("method")
    if method == "work":
        for _ in range(msg["params"]["updates"]):
            time.sleep(0.05)
            send({"jsonrpc": "2.0", "method": "session/update", "params": {}})
        send({"jsonrpc": "2.0", "id": msg["id"], "result": {}})
    elif method == "big":
        text = "x" * msg["params"]["size"]
        send({"jsonrpc": "2.0", "id": msg["id"], "result": {"text": text}})
    elif method == "ask":
        asked_by = msg["id"]
        send({"jsonrpc": "2.0", "id": 999, "method": "question", "params": {}})
    elif msg.get("id") == 999:
        send({"jsonrpc": "2.0", "id": asked_by, "result": {}})
"""


def _busy_client(tmp_path: Path, **kwargs: Any) -> ACPClient:
    script = tmp_path / "busy_agent.py"
    script.write_text(_BUSY_AGENT)
    client = ACPClient([sys.executable, str(script)], cwd=str(tmp_path), **kwargs)
    client.start()
    client.send_request("work", {"updates": 0}, timeout=15.0)
    return client


def test_an_idle_timeout_counts_from_the_agents_last_message(tmp_path: Path) -> None:
    client = _busy_client(tmp_path)
    try:
        client.send_request("work", {"updates": 20}, timeout=0.5, idle=True)

        with pytest.raises(ACPTimeoutError):
            client.send_request("work", {"updates": 20}, timeout=0.5)
    finally:
        client.stop()


def test_a_silent_agent_reaches_the_idle_timeout(tmp_path: Path) -> None:
    client = _busy_client(tmp_path)
    try:
        with pytest.raises(ACPTimeoutError, match="without a message from the agent"):
            client.send_request("never answered", timeout=0.3, idle=True)
    finally:
        client.stop()


def test_waiting_for_our_answer_is_not_the_agent_being_idle(tmp_path: Path) -> None:
    answer = threading.Event()

    def on_request(_method: str, _params: Dict[str, Any]) -> Dict[str, Any]:
        answer.wait(15)
        return {}

    client = _busy_client(tmp_path, on_request=on_request)
    release = threading.Timer(1.0, answer.set)
    release.start()
    try:
        client.send_request("ask", timeout=0.4, idle=True)
        assert answer.is_set()
    finally:
        release.cancel()
        answer.set()
        client.stop()


def test_a_long_message_is_not_read_byte_by_byte(tmp_path: Path) -> None:
    """Byte by byte these 16 MB take several seconds, in blocks a fraction of one."""
    client = _busy_client(tmp_path)
    try:
        started = time.monotonic()
        response = client.send_request("big", {"size": 16_000_000}, timeout=30.0)

        assert response.result is not None
        assert len(response.result["text"]) == 16_000_000
        assert time.monotonic() - started < 2.0
    finally:
        client.stop()
