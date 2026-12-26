"""``/compact``, ``/review`` and ``/goal`` on a codex session."""

from __future__ import annotations

import asyncio
import json
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

import pytest
from _fakes import FakeAsyncVicoaClient
from test_codex_app_server import FakeCodexPipe, _wait_until
from test_codex_native_coalesce import _build_runner, _FakeSession

from integrations.headless.codex.commands import (
    CodexCommand,
    parse_command,
    review_target,
)
from integrations.headless.codex.transport import CodexTransport
from integrations.headless.codex_app_server import CodexAppServerSession

pytestmark = pytest.mark.asyncio

THREAD = "thread-1"
Handler = Callable[[Dict[str, Any]], Dict[str, Any]]


class _Codex:
    """A fake app-server. A handler that raises ``ValueError`` answers with a
    JSON-RPC error."""

    def __init__(self) -> None:
        self.inbox = FakeCodexPipe()
        self.outbox = FakeCodexPipe()
        self.requests: List[Tuple[str, Dict[str, Any]]] = []
        #: What the session answered to :py:meth:`request`, by request id.
        self.replies: Dict[str, Dict[str, Any]] = {}
        self.handlers: Dict[str, Handler] = {
            "thread/start": lambda _params: {"thread": {"id": THREAD}},
        }

    def notify(self, method: str, **params: Any) -> None:
        self.outbox.feed_message(
            {
                "jsonrpc": "2.0",
                "method": method,
                "params": {"threadId": THREAD, **params},
            }
        )

    def request(self, request_id: str, method: str, **params: Any) -> None:
        self.outbox.feed_message(
            {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}
        )

    def turn_started(self, turn_id: str, **params: Any) -> None:
        self.notify("turn/started", turn={"id": turn_id}, **params)

    def turn_completed(self, turn_id: str, **params: Any) -> None:
        self.notify(
            "turn/completed", turn={"id": turn_id, "status": "completed"}, **params
        )

    def goal_updated(self, status: str) -> None:
        self.notify("thread/goal/updated", goal={"objective": "x", "status": status})

    def sent(self, method: str) -> List[Dict[str, Any]]:
        return [params for name, params in self.requests if name == method]

    async def serve(self) -> None:
        while True:
            msg = await self.inbox.read_message()
            if "method" not in msg:
                self.replies[msg["id"]] = msg["result"]
            if "id" not in msg or "method" not in msg:
                continue
            self.requests.append((msg["method"], msg.get("params") or {}))
            handler = self.handlers.get(msg["method"], lambda _params: {})
            reply: Dict[str, Any] = {"jsonrpc": "2.0", "id": msg["id"]}
            try:
                reply["result"] = handler(msg.get("params") or {})
            except ValueError as exc:
                reply["error"] = {"code": -32600, "message": str(exc)}
            self.outbox.feed_message(reply)


async def _with_session(
    scenario: Callable[
        [_Codex, CodexAppServerSession, FakeAsyncVicoaClient], Awaitable[None]
    ],
    handlers: Optional[Dict[str, Handler]] = None,
    report: bool = True,
    **session_options: Any,
) -> None:
    codex = _Codex()
    codex.handlers.update(handlers or {})
    client = FakeAsyncVicoaClient()
    session = CodexAppServerSession(
        vicoa_client=client,
        instance_id="inst-1",
        cwd="/tmp/x",
        transport=CodexTransport(reader=codex.outbox, writer=codex.inbox),
        **session_options,
    )
    server = asyncio.create_task(codex.serve())
    try:
        await asyncio.wait_for(session.start(report=report), timeout=2.0)
        await asyncio.wait_for(scenario(codex, session, client), timeout=5.0)
    finally:
        server.cancel()
        await session.aclose()


def _texts(client: FakeAsyncVicoaClient) -> List[str]:
    return [message["content"] for message in client.sent_messages]


# ---------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "command"),
    [
        ("/compact", CodexCommand("compact", "")),
        ("  /review \n", CodexCommand("review", "")),
        ("/review only the\nmigration", CodexCommand("review", "only the\nmigration")),
        ("/goal ship it", CodexCommand("goal", "ship it")),
        ("/goals", None),
        ("/reviewer", None),
        ("/init", None),
        ("please /compact", None),
        ("", None),
    ],
)
async def test_parse_command(text: str, command: Optional[CodexCommand]) -> None:
    assert parse_command(text) == command


async def test_review_target() -> None:
    assert review_target("") == {"type": "uncommittedChanges"}
    assert review_target("the API") == {"type": "custom", "instructions": "the API"}


# ---------------------------------------------------------------------------
# /compact and /review
# ---------------------------------------------------------------------------


async def test_compact_runs_as_a_turn_and_says_so() -> None:
    async def scenario(codex, session, client) -> None:
        def compact(_params: Dict[str, Any]) -> Dict[str, Any]:
            codex.turn_started("turn-c")
            return {}

        codex.handlers["thread/compact/start"] = compact
        running = asyncio.create_task(session.compact())
        await _wait_until(lambda: session.active_turn_id == "turn-c")
        assert session.status == "ACTIVE"
        assert not running.done()

        codex.notify("item/completed", item={"id": "i", "type": "contextCompaction"})
        codex.turn_completed("turn-c")
        await running

        assert _texts(client) == ["Context compacted"]
        assert session.status == "AWAITING_INPUT"
        assert session.active_turn_id is None

    await _with_session(scenario)


async def test_review_sends_its_target_and_the_current_settings() -> None:
    async def scenario(codex, session, client) -> None:
        def review(_params: Dict[str, Any]) -> Dict[str, Any]:
            codex.notify(
                "item/completed", item={"type": "exitedReviewMode", "review": "Fine."}
            )
            codex.notify(
                "item/completed", item={"type": "agentMessage", "text": "Fine."}
            )
            codex.turn_completed("turn-r")
            return {"turn": {"id": "turn-r"}, "reviewThreadId": THREAD}

        codex.handlers["review/start"] = review
        await session.review("the migration")

        assert codex.sent("review/start") == [
            {
                "threadId": THREAD,
                "target": {"type": "custom", "instructions": "the migration"},
            }
        ]
        (settings,) = codex.sent("thread/settings/update")
        assert settings["threadId"] == THREAD
        assert settings["model"] == "gpt-5.5" and settings["effort"] == "high"
        assert settings["approvalPolicy"] == "on-request"
        assert _texts(client) == ["Fine."]
        assert session.active_turn_id is None

    await _with_session(scenario, model="gpt-5.5", effort="high")


async def test_a_refused_command_is_reported_and_settles() -> None:
    async def scenario(codex, session, client) -> None:
        def refuse(_params: Dict[str, Any]) -> Dict[str, Any]:
            raise ValueError("no such method")

        codex.handlers["thread/compact/start"] = refuse
        await session.compact()

        assert len(client.sent_messages) == 1
        assert "couldn't compact" in _texts(client)[0]
        assert "no such method" in _texts(client)[0]
        assert session.status == "AWAITING_INPUT"

    await _with_session(scenario)


# ---------------------------------------------------------------------------
# /goal
# ---------------------------------------------------------------------------


async def test_goal_is_set_active_with_the_current_settings_first() -> None:
    async def scenario(codex, session, _client) -> None:
        codex.handlers["thread/goal/get"] = lambda _params: {"goal": None}
        answer = await session.run_goal_command("ship it")

        assert answer.startswith("Goal set.")
        assert [name for name, _ in codex.requests[-3:]] == [
            "thread/goal/get",
            "thread/settings/update",
            "thread/goal/set",
        ]
        assert codex.sent("thread/settings/update")[0]["sandboxPolicy"] == {
            "type": "dangerFullAccess"
        }
        assert codex.sent("thread/goal/set") == [
            {
                "threadId": THREAD,
                "origin": "user",
                "objective": "ship it",
                "status": "active",
            }
        ]
        assert session.goal_status == "active"

    await _with_session(scenario, permission_mode="bypassPermissions")


async def test_a_new_goal_replaces_the_old_one() -> None:
    async def scenario(codex, session, _client) -> None:
        codex.handlers["thread/goal/get"] = lambda _params: {
            "goal": {"objective": "old", "status": "complete"}
        }
        await session.run_goal_command("new")
        names = [name for name, _ in codex.requests]
        assert names.index("thread/goal/clear") < names.index("thread/goal/set")

    await _with_session(scenario)


@pytest.mark.parametrize(
    ("args", "sent_status", "answer"),
    [
        ("pause", "paused", "Goal paused. `/goal resume` continues it."),
        ("resume", "active", "Goal resumed."),
    ],
)
async def test_goal_pause_and_resume(args: str, sent_status: str, answer: str) -> None:
    async def scenario(codex, session, _client) -> None:
        codex.handlers["thread/goal/get"] = lambda _params: {
            "goal": {"objective": "x", "status": "active"}
        }
        assert await session.run_goal_command(args) == answer
        assert codex.sent("thread/goal/set") == [
            {"threadId": THREAD, "origin": "user", "status": sent_status}
        ]

    await _with_session(scenario)


async def test_goal_without_arguments_shows_it() -> None:
    async def scenario(codex, session, _client) -> None:
        assert (await session.run_goal_command("")).startswith("No goal is set.")
        codex.handlers["thread/goal/get"] = lambda _params: {
            "goal": {
                "objective": "ship it",
                "status": "usageLimited",
                "tokensUsed": 12345,
                "timeUsedSeconds": 200,
            }
        }
        assert await session.run_goal_command("") == (
            "**Goal (stopped at the usage limit):** ship it\n\n"
            "12,345 tokens used, 3 min"
        )

    await _with_session(scenario)


async def test_goal_error_is_the_answer() -> None:
    async def scenario(codex, session, _client) -> None:
        def refuse(_params: Dict[str, Any]) -> Dict[str, Any]:
            raise ValueError("goals feature is disabled")

        codex.handlers["thread/goal/get"] = refuse
        assert await session.run_goal_command("ship it") == (
            "⚠️ Codex couldn't change the goal: goals feature is disabled"
        )

    await _with_session(scenario)


# ---------------------------------------------------------------------------
# Turns codex starts by itself
# ---------------------------------------------------------------------------


async def test_a_turn_codex_starts_shows_as_working_and_can_be_stopped() -> None:
    async def scenario(codex, session, client) -> None:
        await session.run_goal_command("ship it")
        codex.turn_started("auto-1")
        await _wait_until(lambda: session.status == "ACTIVE")

        await session.interrupt()
        assert [name for name, _ in codex.requests[-2:]] == [
            "thread/goal/set",
            "turn/interrupt",
        ]
        assert codex.sent("thread/goal/set")[-1]["status"] == "paused"
        assert codex.sent("turn/interrupt")[0]["turnId"] == "auto-1"

        codex.notify("turn/completed", turn={"id": "auto-1", "status": "interrupted"})
        await _wait_until(lambda: session.status == "AWAITING_INPUT")
        assert session.active_turn_id is None
        assert client.turn_end_writes == []

    await _with_session(scenario)


async def test_only_the_goals_last_turn_ends_the_agents_turn() -> None:
    async def scenario(codex, session, client) -> None:
        await session.run_goal_command("ship it")
        codex.turn_started("auto-1")
        codex.turn_completed("auto-1")
        codex.turn_started("auto-2")
        await _wait_until(lambda: session.active_turn_id == "auto-2")
        assert client.turn_end_writes == []

        codex.goal_updated("complete")
        codex.turn_completed("auto-2")
        await _wait_until(lambda: client.turn_end_writes == ["status"])
        assert _texts(client) == ["Goal complete."]
        assert session.status == "AWAITING_INPUT"

    await _with_session(scenario)


async def test_a_goal_that_stops_while_idle_leaves_the_session_waiting() -> None:
    async def scenario(codex, session, client) -> None:
        await session.run_goal_command("ship it")
        codex.goal_updated("usageLimited")
        await _wait_until(lambda: len(client.sent_messages) == 1)
        await _wait_until(lambda: session.status == "AWAITING_INPUT")
        assert "usage limit" in _texts(client)[0]

    await _with_session(scenario)


async def test_a_message_waits_for_its_own_turn_only() -> None:
    async def scenario(codex, session, _client) -> None:
        codex.turn_started("auto-1")
        await _wait_until(lambda: session.active_turn_id == "auto-1")

        def start(_params: Dict[str, Any]) -> Dict[str, Any]:
            codex.turn_completed("auto-1")
            codex.turn_started("turn-2")
            return {"turn": {"id": "turn-2"}}

        codex.handlers["turn/start"] = start
        running = asyncio.create_task(session.on_user_message("hello"))
        await _wait_until(lambda: session._own_turn_id == "turn-2")
        await asyncio.sleep(0.05)
        assert not running.done()
        assert session.active_turn_id == "turn-2"
        assert session.status == "ACTIVE"

        codex.turn_completed("turn-2")
        await running
        assert session.active_turn_id is None

    await _with_session(scenario)


async def test_the_next_goal_turn_outlives_our_own() -> None:
    async def scenario(codex, session, _client) -> None:
        codex.handlers["turn/start"] = lambda _params: {"turn": {"id": "turn-1"}}
        running = asyncio.create_task(session.on_user_message("hello"))
        await _wait_until(lambda: session._own_turn_id == "turn-1")
        codex.turn_completed("turn-1")
        codex.turn_started("auto-1")
        await running
        await _wait_until(lambda: session.active_turn_id == "auto-1")
        await _wait_until(lambda: session.status == "ACTIVE")

    await _with_session(scenario)


async def test_a_sub_agents_turns_are_not_ours() -> None:
    async def scenario(codex, session, _client) -> None:
        codex.handlers["turn/start"] = lambda _params: {"turn": {"id": "turn-1"}}
        running = asyncio.create_task(session.on_user_message("hello"))
        await _wait_until(lambda: session._own_turn_id == "turn-1")
        codex.outbox.feed_message(
            {
                "jsonrpc": "2.0",
                "method": "turn/started",
                "params": {"threadId": "child", "turn": {"id": "c"}},
            }
        )
        codex.outbox.feed_message(
            {
                "jsonrpc": "2.0",
                "method": "turn/completed",
                "params": {
                    "threadId": "child",
                    "turn": {"id": "c", "status": "completed"},
                },
            }
        )
        await asyncio.sleep(0.05)
        assert not running.done()
        assert session.active_turn_id == "turn-1"
        codex.turn_completed("turn-1")
        await running

    await _with_session(scenario)


async def test_settings_changed_mid_goal_reach_codex() -> None:
    async def scenario(codex, session, _client) -> None:
        session.model = "gpt-5.5"
        await session.settings_changed()
        assert codex.sent("thread/settings/update") == []

        await session.run_goal_command("ship it")
        session.model = "gpt-5.6"
        await session.settings_changed()
        assert codex.sent("thread/settings/update")[-1]["model"] == "gpt-5.6"

    await _with_session(scenario)


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------


class _CommandSession(_FakeSession):
    def __init__(self) -> None:
        super().__init__()
        self.active_turn_id: Optional[str] = None
        self.goal_status: Optional[str] = None
        self.can_pause = True
        self.turn_open = False
        self.ran: List[str] = []
        self.steered: List[str] = []

    async def deliver_user_message(self, text: str, attachments: tuple = ()) -> None:
        self.ran.append(text)
        await super().deliver_user_message(text, attachments)

    async def interrupt(self) -> bool:
        self.ran.append("<interrupt>")
        if self.goal_status == "active" and self.can_pause:
            self.goal_status = "paused"
        return True

    async def mark_awaiting_input(self) -> None:
        return None

    async def compact(self) -> None:
        self.ran.append("<compact>")

    async def review(self, instructions: str) -> None:
        self.ran.append(f"<review {instructions}>")

    async def run_goal_command(self, args: str) -> str:
        self.ran.append(f"<goal {args}>")
        return "Goal set."

    async def settle_if_idle(self) -> None:
        return None

    async def steer(self, text: str, _attachments: tuple = ()) -> bool:
        self.steered.append(text)
        return True


async def _consume(session: _CommandSession, *texts: str) -> Any:
    runner = _build_runner(session)
    for index, text in enumerate(texts):
        runner._turn_queue.put_nowait((text, (), f"m{index}"))
    consumer = asyncio.create_task(runner._consume_user_messages())
    try:
        await _wait_until(
            lambda: runner._turn_queue.empty() and runner._held_command is None
        )
        await asyncio.sleep(0.02)
    finally:
        runner.running = False
        consumer.cancel()
    return runner


async def test_a_command_runs_between_the_messages_around_it() -> None:
    session = _CommandSession()
    runner = await _consume(session, "a", "b", "/compact", "c", "/review the API")
    assert session.ran == ["a\n\nb", "<compact>", "c", "<review the API>"]
    assert runner.vicoa_client.mark_consumed_calls == ["m0", "m1", "m2", "m3", "m4"]


async def test_a_cancelled_command_does_not_run() -> None:
    session = _CommandSession()
    runner = _build_runner(session)
    runner._cancelled_message_ids.add("m1")
    runner._turn_queue.put_nowait(("a", (), "m0"))
    runner._turn_queue.put_nowait(("/compact", (), "m1"))
    consumer = asyncio.create_task(runner._consume_user_messages())
    try:
        await _wait_until(lambda: "m1" not in runner._cancelled_message_ids)
    finally:
        runner.running = False
        consumer.cancel()
    assert session.ran == ["a"]


async def test_goal_runs_at_once_even_while_a_turn_runs() -> None:
    session = _CommandSession()
    runner = _build_runner(session)
    await runner._route("/goal pause", (), "m1")
    assert session.ran == ["<goal pause>"]
    assert runner._turn_queue.empty()
    assert runner.vicoa_client.mark_consumed_calls == ["m1"]


async def test_compact_and_review_leave_a_goals_turn_alone() -> None:
    session = _CommandSession()
    session.active_turn_id = "auto-1"
    runner = await _consume(session, "/compact")
    assert session.ran == []
    assert "Stop it first" in runner.vicoa_client.sent_messages[0]["content"]


async def test_a_command_is_not_steered_into_the_running_turn() -> None:
    session = _CommandSession()
    session.active_turn_id = "turn-1"
    runner = _build_runner(session)
    await runner._route("/compact", (), "m1")
    await runner._steer_queued_message("m1")
    assert session.steered == []
    assert "stays queued" in runner.vicoa_client.sent_messages[0]["content"]
    assert runner._turn_queue.qsize() == 1


async def test_a_command_with_a_file_is_an_ordinary_message() -> None:
    from vicoa.attachments import AttachmentRef

    session = _CommandSession()
    runner = _build_runner(session)
    attachment = AttachmentRef("att-1", "image/png", "a.png")
    await runner._route("/goal like this", (attachment,), "m1")
    assert session.ran == []
    assert runner._turn_queue.qsize() == 1


@pytest.mark.parametrize("can_pause", [True, False])
async def test_stop_says_the_goal_is_paused_only_when_it_is(can_pause: bool) -> None:
    session = _CommandSession()
    session.goal_status = "active"
    session.can_pause = can_pause
    runner = _build_runner(session)
    await runner._route(json.dumps({"type": "control", "setting": "interrupt"}))
    assert session.ran == ["<interrupt>"]
    notice = runner.vicoa_client.sent_messages[0]["content"]
    assert ("/goal resume" in notice) is can_pause
