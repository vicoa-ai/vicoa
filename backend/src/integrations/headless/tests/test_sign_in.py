from __future__ import annotations

import asyncio
from typing import Any, Dict, List, Optional

import pytest
from _fakes import FakeAsyncVicoaClient
from claude_agent_sdk import AssistantMessage, SystemMessage, TextBlock
from test_codex_app_server import _wait_until
from test_codex_commands import _Codex, _with_session
from test_codex_native_coalesce import _build_runner, _FakeSession

from integrations.headless.claude_code import InboundUserMessage
from integrations.headless.codex.transport import CodexTransportClosed
from integrations.headless.codex_app_server import CodexAppServerSession
from integrations.headless.sign_in import codex_needs_sign_in

pytestmark = pytest.mark.asyncio


# ---- Claude Code -------------------------------------------------------------


NOT_LOGGED_IN = "Not logged in · Please run /login"
EXPIRED = "Failed to authenticate: OAuth session expired and could not be refreshed"


async def _claude_error(
    runner: Any, error: Optional[str], key_source: str, text: str = NOT_LOGGED_IN
) -> Dict[str, Any]:
    await runner._process_sdk_message(
        SystemMessage(subtype="init", data={"apiKeySource": key_source})
    )
    await runner._process_sdk_message(
        AssistantMessage(
            content=[TextBlock(text)],
            model="<synthetic>",
            error=error,
        )
    )
    return runner.vicoa_client.sent_messages[-1]


@pytest.mark.parametrize(
    ("error", "text"),
    [("authentication_failed", NOT_LOGGED_IN), (None, EXPIRED), ("unknown", EXPIRED)],
)
async def test_claude_signed_out(
    make_runner, monkeypatch, error: Optional[str], text: str
) -> None:
    runner = make_runner(vicoa_client=FakeAsyncVicoaClient())
    sent = await _claude_error(runner, error, "none", text)
    assert sent["content"] == text
    assert sent["message_metadata"] == {"sign_in": {"agent": "claude"}}

    reconnects: List[bool] = []

    async def reconnect() -> bool:
        reconnects.append(True)
        runner._reconnect_for_sign_in = False
        return True

    monkeypatch.setattr(runner, "_reconnect_claude_client", reconnect)
    await runner.run_conversation_turn(InboundUserMessage("hello"))
    await runner.run_conversation_turn(InboundUserMessage("hello"))
    assert reconnects == [True]


@pytest.mark.parametrize(
    ("error", "key_source"),
    [
        ("authentication_failed", "ANTHROPIC_API_KEY"),
        ("billing_error", "none"),
    ],
)
async def test_claude_errors_a_sign_in_does_not_fix(
    make_runner, error: str, key_source: str
) -> None:
    runner = make_runner(vicoa_client=FakeAsyncVicoaClient())
    sent = await _claude_error(runner, error, key_source)
    assert not sent.get("message_metadata")
    assert not runner._reconnect_for_sign_in


# ---- Codex -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("info", "needed"),
    [
        ("unauthorized", True),
        ({"httpConnectionFailed": {"httpStatusCode": 401}}, True),
        ({"httpConnectionFailed": {"httpStatusCode": 503}}, False),
        ({"httpConnectionFailed": None}, False),
        ("usageLimitExceeded", False),
        (None, False),
    ],
)
async def test_codex_error_info(info: Any, needed: bool) -> None:
    assert codex_needs_sign_in({"message": "x", "codexErrorInfo": info}) is needed


@pytest.mark.parametrize(
    ("config", "metadata"),
    [
        ({}, {"sign_in": {"agent": "codex"}}),
        ({"openai_base_url": "http://127.0.0.1:18080/v1"}, None),
    ],
    ids=["signed out", "own model server"],
)
async def test_codex_signed_out(
    config: Dict[str, Any], metadata: Optional[Dict[str, Any]]
) -> None:
    error = {"message": "401 Unauthorized", "codexErrorInfo": "unauthorized"}

    async def scenario(
        codex: _Codex, session: CodexAppServerSession, client: FakeAsyncVicoaClient
    ) -> None:
        def start_turn(_params: Dict[str, Any]) -> Dict[str, Any]:
            codex.turn_started("turn-1")
            turn = {"id": "turn-1", "status": "failed", "error": error}
            codex.notify("turn/completed", turn=turn)
            return {"turn": {"id": "turn-1"}}

        codex.handlers["turn/start"] = start_turn
        await session.on_user_message("hello")
        await _wait_until(lambda: session.status == "AWAITING_INPUT")
        [sent] = client.sent_messages
        assert sent["message_metadata"] == metadata
        assert session.needs_sign_in is (metadata is not None)

    await _with_session(
        scenario, handlers={"config/read": lambda _params: {"config": config}}
    )


class _SignedOutSession(_FakeSession):
    def __init__(self) -> None:
        super().__init__()
        self.needs_sign_in = True
        self.thread_id = "thread-1"
        self.model, self.effort, self.permission_mode = "m-2", "high", "ask"
        self.closed = False
        self.awaiting_input = False

    async def aclose(self) -> None:
        self.closed = True

    async def mark_awaiting_input(self) -> None:
        self.awaiting_input = True


async def test_codex_restarts_on_the_same_thread(monkeypatch) -> None:
    old = _SignedOutSession()
    runner = _build_runner(old)
    runner.codex_subproc = None
    client = FakeAsyncVicoaClient()
    monkeypatch.setattr(runner, "vicoa_client", client)
    fresh = _FakeSession()
    failures: List[Exception] = [CodexTransportClosed("codex exited")]

    async def start_codex(*, report: bool) -> None:
        assert old.closed and report
        if failures:
            raise failures.pop()
        monkeypatch.setattr(runner, "session", fresh)

    monkeypatch.setattr(runner, "_start_codex", start_codex)
    runner._consumer_task = asyncio.create_task(runner._consume_user_messages())
    try:
        await runner._route("hello", (), "m-1")
        await _wait_until(lambda: old.awaiting_input)
        [sent] = client.sent_messages
        assert "Codex couldn't restart" in sent["content"]

        await runner._route("hello", (), "m-2")
        await _wait_until(lambda: bool(fresh.delivered))
    finally:
        runner.running = False
        runner._consumer_task.cancel()
        await asyncio.gather(runner._consumer_task, return_exceptions=True)
    assert old.delivered == []
    assert fresh.delivered == [("hello", ())]
    assert (runner.thread_id, runner.model, runner.effort) == (
        "thread-1",
        "m-2",
        "high",
    )
    assert runner.permission_mode == "ask"
