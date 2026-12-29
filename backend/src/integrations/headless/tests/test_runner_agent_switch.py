"""Both runners' side of a switch (``integrations/headless/agent_switch.py``)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional
from unittest.mock import AsyncMock, MagicMock

import pytest

import test_acp_standby as acp
import test_antigravity_session as antigravity
import test_pi_family_standby as pi
import test_run_with as consumers
from integrations.headless import acp_base, agent_switch, claude_code
from integrations.headless.agent_switch import (
    Handoff,
    hand_over,
    hand_over_blocking,
    take_over,
    take_over_token,
)
from integrations.headless.antigravity import runner as antigravity_runner
from integrations.headless.claude_code import InboundUserMessage
from integrations.headless.codex_native import CodexNativeRunner
from protocol.agent_switch import TAKE_OVER_TOKEN_ENV
from test_antigravity_session import canned_models, fake_binary  # noqa: F401  (fixtures)
from vicoa.sdk.exceptions import APIError
from vicoa.standby import StandbyDiscarded

HISTORY = "<chat-history>\nUser: hi\n</chat-history>"


def for_agent(agent: str, **settings: str) -> Dict[str, Any]:
    return {"run_with": {"agent": agent, **settings}}


def message(id: str, content: str, metadata: Optional[dict] = None) -> Dict[str, Any]:
    return {
        "id": id,
        "content": content,
        "sender_type": "USER",
        "message_metadata": metadata,
    }


class FakeSwitchServer:
    def __init__(self, *states: Any) -> None:
        self.states = list(states)
        self.asked: List[str] = []
        self.taken: List[Dict[str, Any]] = []
        self.over = False
        self.messages: List[Dict[str, Any]] = []

    def switch(self, _session_id: str, message_id: str) -> str:
        self.asked.append(message_id)
        state = self.states.pop(0)
        if isinstance(state, Exception):
            raise state
        return state

    def take(self, _session_id: str, token: str, **given: Any) -> Dict[str, Any]:
        self.taken.append({"token": token, **given})
        if self.over:
            raise APIError(409, "the switch is over")
        return {"history": HISTORY, "messages": self.messages}

    def on(self, client: Any) -> Any:
        client.switch_agent = AsyncMock(side_effect=self.switch)
        client.take_over_session = AsyncMock(side_effect=self.take)
        return client

    def on_blocking(self, client: Any) -> Any:
        client.switch_agent = self.switch
        client.take_over_session = self.take
        return client


@pytest.fixture(autouse=True)
def quick(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(agent_switch, "_POLL_SECONDS", 0.001)


@pytest.fixture
def launched_to_take_over(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(TAKE_OVER_TOKEN_ENV, "tok")


# ----- the shared part -----


def test_the_history_goes_before_the_first_prompt_that_is_not_a_command() -> None:
    handoff = Handoff(history=HISTORY)

    assert handoff.prepend_history("/compact") == "/compact"
    assert handoff.prepend_history("go on") == f"{HISTORY}\n\ngo on"
    assert handoff.prepend_history("and then?") == "and then?"
    assert Handoff().prepend_history("hello") == "hello"


def test_what_the_agent_starts_does_not_inherit_the_token(
    launched_to_take_over: None,
) -> None:
    assert take_over_token() == "tok"
    assert take_over_token() is None


async def test_it_waits_for_the_other_agent_and_outlasts_a_failed_request() -> None:
    server = FakeSwitchServer("starting", RuntimeError("down"), "starting", "done")
    assert await hand_over(server.on(MagicMock()), "s", "m") is True
    assert server.asked == ["m"] * 4


@pytest.mark.parametrize("state,left", [("done", True), ("failed", False)])
def test_the_blocking_twin(state: str, left: bool) -> None:
    server = FakeSwitchServer("starting", state)
    assert hand_over_blocking(server.on_blocking(MagicMock()), "s", "m") is left


async def test_nothing_runs_when_the_switch_is_over() -> None:
    server = FakeSwitchServer()
    server.over = True
    with pytest.raises(StandbyDiscarded):
        await take_over(
            server.on(MagicMock()),
            "s",
            "tok",
            agent_type="codex",
            session_config={},
            remembers=False,
        )


async def test_the_first_message_has_no_settings_left_to_apply() -> None:
    server = FakeSwitchServer()
    server.messages = [
        message("m1", "go", for_agent("codex", model="gpt")),
        message("m2", "more", for_agent("codex", model="gpt")),
    ]
    handoff = await take_over(
        server.on(MagicMock()),
        "s",
        "tok",
        agent_type="codex",
        session_config={},
        remembers=False,
    )
    assert [m["message_metadata"] for m in handoff.messages] == [
        {},
        for_agent("codex", model="gpt"),
    ]


# ----- leaving -----


@pytest.fixture(
    params=[consumers._codex, consumers._pi, consumers._antigravity],
    ids=["codex", "pi", "antigravity"],
)
def runner(request: pytest.FixtureRequest) -> Any:
    built = request.param()
    built.session_id = "sess-1"
    return built


async def test_a_message_for_another_agent_is_handed_over_when_its_turn_comes(
    runner: Any,
) -> None:
    server = FakeSwitchServer("starting", "done")
    runner.vicoa_client = server.on(MagicMock())
    async with consumers._consuming(runner) as session:
        session.turn_active = session.turn_open = False
        consumers._queue(runner, "running")
        await consumers._until(lambda: len(session.turns) == 1)
        consumers._queue(runner, "before")
        consumers._queue(runner, "for the other", for_agent("other", model="x"))
        consumers._queue(runner, "after")
        assert server.asked == []

        session.gate.set()
        await consumers._until(lambda: runner._handed_over)
        await asyncio.sleep(0.01)
        consumed = [call.args[0] for call in runner._mark_message_consumed.mock_calls]

    assert [text for text, *_ in session.turns] == ["running", "before"]
    assert consumed == ["running", "before"]
    assert runner.running is False


async def test_the_session_goes_on_when_the_other_agent_cannot_start(
    runner: Any,
) -> None:
    server = FakeSwitchServer("failed")
    runner.vicoa_client = server.on(MagicMock())
    async with consumers._consuming(runner) as session:
        session.turn_active = session.turn_open = False
        consumers._queue(runner, "for the other", for_agent("other", model="x"))
        consumers._queue(runner, "after")
        await consumers._until(lambda: len(session.turns) == 1)

    assert session.turns == [("after", "old", "low")]
    assert runner._handed_over is False


async def test_the_history_reaches_the_agent_once(runner: Any) -> None:
    runner._handoff = Handoff(history=HISTORY)
    async with consumers._consuming(runner) as session:
        session.gate.set()
        consumers._queue(runner, "one")
        await consumers._until(lambda: len(session.turns) == 1)
        consumers._queue(runner, "two")
        await consumers._until(lambda: len(session.turns) == 2)

    assert [text for text, *_ in session.turns] == [f"{HISTORY}\n\none", "two"]


def _acp_with_queue(server: FakeSwitchServer) -> Any:
    wrapper = consumers._build_wrapper(vicoa_client=server.on_blocking(MagicMock()))
    wrapper.session_id = consumers._SESSION_ID
    wrapper.send_prompt = MagicMock()  # type: ignore[method-assign]
    wrapper._run_with.note("m2", for_agent("other"))
    wrapper.message_queue = [("a", (), "m1"), ("b", (), "m2"), ("c", (), "m3")]
    return wrapper


def test_acp_hands_over_and_does_not_end_the_session() -> None:
    server = FakeSwitchServer("starting", "done")
    wrapper = _acp_with_queue(server)

    wrapper._drain_and_dispatch_queue()
    wrapper.send_prompt.assert_called_once_with("a", ())
    assert server.asked == []

    wrapper._drain_and_dispatch_queue()
    assert server.asked == ["m2", "m2"]
    assert wrapper.running is False

    wrapper._registered = True
    wrapper._ws_client = wrapper._ws_thread = None
    wrapper._cleanup(final_status="COMPLETED")
    wrapper.vicoa_client.end_session.assert_not_called()
    wrapper.vicoa_client.update_agent_instance_status.assert_called_once()


def test_acp_goes_on_when_the_other_agent_cannot_start() -> None:
    wrapper = _acp_with_queue(FakeSwitchServer("failed"))
    for _ in range(3):
        wrapper._drain_and_dispatch_queue()

    assert [call.args[0] for call in wrapper.send_prompt.mock_calls] == ["a", "c"]
    assert wrapper.running is True


def test_acp_takes_a_message_that_comes_twice_once() -> None:
    wrapper = consumers._build_wrapper(vicoa_client=MagicMock())
    wrapper.message_queue = []
    wrapper.last_message_id = "a1"
    wrapper.vicoa_client.mark_message_requires_input.return_value = [
        message("m1", "hello", for_agent("other"))
    ]

    wrapper._on_ws_user_message(message("m1", "hello", for_agent("other")))
    wrapper._set_awaiting_input_state()

    assert wrapper.message_queue == [("hello", (), "m1")]


def _claude(make_runner: Callable[..., Any], server: FakeSwitchServer) -> Any:
    runner = make_runner(vicoa_client=server.on(consumers.FakeAsyncVicoaClient()))
    runner._run_with.note("m1", for_agent("codex"))
    for text, mid in [("a", "m1"), ("b", "m2")]:
        runner._user_message_queue.put_nowait(InboundUserMessage(text, (), mid))
    return runner


async def test_claude_hands_over(make_runner: Callable[..., Any]) -> None:
    server = FakeSwitchServer("starting", "done")
    runner = _claude(make_runner, server)

    first = await runner._wait_for_user_input()
    assert (first.content, first.message_id) == ("a", "m1")
    assert await runner.run_conversation_turn(first) is None

    assert server.asked == ["m1", "m1"]
    assert (runner._handed_over, runner.running) == (True, False)
    assert runner.vicoa_client.mark_consumed_calls == []


async def test_claude_goes_on_when_the_other_agent_cannot_start(
    make_runner: Callable[..., Any],
) -> None:
    runner = _claude(make_runner, FakeSwitchServer("failed"))

    following = await runner.run_conversation_turn(await runner._wait_for_user_input())

    assert (following.content, following.message_id) == ("b", "m2")
    assert runner._handed_over is False


async def test_claude_waits_for_its_background_work(
    make_runner: Callable[..., Any],
) -> None:
    server = FakeSwitchServer("done")
    runner = _claude(make_runner, server)
    runner._pending_background_tasks = {"task"}

    leaving = asyncio.create_task(runner._hand_over("m1"))
    await asyncio.sleep(0.01)
    assert server.asked == []
    leaving.cancel()


# ----- arriving -----


async def test_pi_starts_before_it_takes_the_session(
    monkeypatch: pytest.MonkeyPatch, launched_to_take_over: None
) -> None:
    harness = pi.Harness(monkeypatch, standby=False)
    server = FakeSwitchServer()
    server.messages = [message("m1", "go on", for_agent("pi", model="m"))]
    server.on(harness.client)
    before: List[Any] = []

    def take(*args: Any, **kwargs: Any) -> Dict[str, Any]:
        before.extend(harness.client.calls)
        assert harness.transports[0].requests
        return server.take(*args, **kwargs)

    harness.client.take_over_session.side_effect = take  # type: ignore[attr-defined]
    harness.runner = pi.make_runner(is_resuming=True, agent_session_id="pi-sess-1")
    task = asyncio.create_task(harness.runner.run())
    await harness.wait_for(lambda: bool(harness.prompts))

    assert before == []
    assert harness.prompts == [f"{HISTORY}\n\ngo on"]
    [taken] = server.taken
    assert (taken["token"], taken["agent_type"], taken["remembers"]) == (
        "tok",
        "pi",
        True,
    )
    assert taken["session_config"]["takes_run_with"] is True
    assert "register" not in harness.client.names()
    assert ("status", "AWAITING_INPUT") not in harness.client.calls
    await pi.settle_turn(harness.transports[0])
    assert await harness.stop(task) == 0


async def test_pi_leaves_quietly_when_the_switch_is_over(
    monkeypatch: pytest.MonkeyPatch, launched_to_take_over: None
) -> None:
    harness = pi.Harness(monkeypatch, standby=False)
    server = FakeSwitchServer()
    server.over = True
    server.on(harness.client)

    assert await pi.make_runner(is_resuming=True).run() == 0

    assert harness.client.calls == []
    assert harness.registered_marks == []


async def test_antigravity_starts_before_it_takes_the_session(
    monkeypatch: pytest.MonkeyPatch,
    launched_to_take_over: None,
    fake_binary: str,  # noqa: F811 - the fixture imported above
    tmp_path: Path,
) -> None:
    client = antigravity.RecordingClient()
    server = FakeSwitchServer()
    server.messages = [message("m1", "go on")]
    server.on(client)
    client.end_session = AsyncMock()  # type: ignore[attr-defined]
    client.close = AsyncMock()  # type: ignore[attr-defined]
    client.mark_message_consumed = AsyncMock()  # type: ignore[attr-defined]
    monkeypatch.setattr(antigravity_runner, "AsyncVicoaClient", lambda **_: client)
    monkeypatch.setattr(antigravity_runner, "AsyncSessionHeartbeat", pi.FakeHeartbeat)
    monkeypatch.setattr(
        antigravity_runner.AntigravityRunner, "_start_ws_client", lambda _self: None
    )
    written_before: List[Any] = []

    def take(*args: Any, **kwargs: Any) -> Dict[str, Any]:
        written_before.extend(client.metadata_patches + client.statuses)
        return server.take(*args, **kwargs)

    client.take_over_session.side_effect = take  # type: ignore[attr-defined]
    runner = antigravity_runner.AntigravityRunner(
        vicoa_api_key="key",
        vicoa_base_url="https://agents.example",
        session_id="sess-1",
        cwd=str(tmp_path),
        agent_name="Antigravity",
        agent_command=fake_binary,
        is_resuming=True,
    )
    task = asyncio.create_task(runner.run())
    async with asyncio.timeout(10):
        while client.statuses[-1:] != ["AWAITING_INPUT"]:
            await asyncio.sleep(0.01)

    assert written_before == []
    assert server.taken[0]["remembers"] is False
    assert client.metadata("antigravity_conversation_id")
    assert client.statuses == ["ACTIVE", "AWAITING_INPUT"]
    runner.running = False
    task.cancel()
    assert await task == 0


class _CodexSession:
    needs_sign_in = False

    def __init__(self, resumed: bool) -> None:
        self.resumed = resumed
        self.adopted = False

    async def adopt(self) -> None:
        self.adopted = True


@pytest.mark.parametrize(
    "own_thread,resumed,remembers",
    [(None, False, False), ("t1", False, False), ("t1", True, True)],
)
async def test_codex_says_whether_it_has_its_own_conversation_back(
    own_thread: Optional[str], resumed: bool, remembers: bool
) -> None:
    server = FakeSwitchServer()
    built = CodexNativeRunner(
        vicoa_api_key="key",
        vicoa_base_url="https://agents.example",
        session_id="sess-1",
        cwd="/work/repo",
        agent_name="Codex",
        initial_prompt=None,
        auth_method="chatgpt",
        codex_api_key=None,
        openai_api_key=None,
        thread_id=own_thread,
        is_resuming=True,
    )
    built.vicoa_client = server.on(MagicMock())
    session = _CodexSession(resumed)

    async def start(*, report: bool) -> None:
        assert report is False and server.taken == []
        built.session = session  # type: ignore[assignment]

    built._start_codex = start  # type: ignore[method-assign]
    await built._take_over("tok")

    assert server.taken[0]["remembers"] is remembers
    assert session.adopted is not remembers
    assert built._handoff.history == HISTORY


@pytest.mark.parametrize("own_transcript", [True, False])
async def test_claude_says_whether_it_has_its_own_conversation_back(
    make_runner: Callable[..., Any],
    monkeypatch: pytest.MonkeyPatch,
    own_transcript: bool,
) -> None:
    server = FakeSwitchServer()
    runner = make_runner(vicoa_client=server.on(consumers.FakeAsyncVicoaClient()))
    runner.model = runner.thinking_effort = runner.permission_mode = None
    runner._build_claude_options = lambda: {"resume": runner.is_resuming}
    engine = MagicMock(connect=AsyncMock())
    connect_with = MagicMock(return_value=engine)
    monkeypatch.setattr(claude_code, "ClaudeSDKClient", connect_with)
    monkeypatch.setattr(claude_code, "has_session", lambda _id: own_transcript)

    await runner._take_over("tok")

    connect_with.assert_called_once_with(options={"resume": own_transcript})
    engine.connect.assert_awaited_once()
    assert server.taken[0]["remembers"] is own_transcript


@pytest.fixture
def acp_harness(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, launched_to_take_over: None
) -> Any:
    monkeypatch.setattr(Path, "home", staticmethod(lambda: tmp_path))
    events: List[str] = []
    server = FakeSwitchServer()
    server.messages = [message("m1", "go on")]

    def client(**_kwargs: Any) -> Any:
        fake = server.on_blocking(acp._FakeVicoa(events))
        take = fake.take_over_session

        def recorded(*args: Any, **kwargs: Any) -> Dict[str, Any]:
            events.append("take over")
            return take(*args, **kwargs)

        fake.take_over_session = recorded
        return fake

    monkeypatch.setattr(acp_base, "VicoaClient", client)
    monkeypatch.setattr(acp_base, "ACPClient", lambda **kw: acp._FakeACP(events, **kw))
    monkeypatch.setattr(
        acp_base, "SessionHeartbeat", lambda **_: acp._FakeHeartbeat(events)
    )
    monkeypatch.setattr(
        acp_base, "SessionMessagesWsClient", lambda **_: acp._FakeWs(events)
    )
    config = acp._Config()
    config.is_resuming = True
    harness = acp._Harness(acp_base.ACPWrapperBase(config), events)
    harness.server = server  # type: ignore[attr-defined]
    return harness


def test_acp_starts_before_it_takes_the_session(acp_harness: Any) -> None:
    acp_harness.wrapper._setup()
    acp_harness.settle()

    events = acp_harness.events
    before = events[: events.index("take over")]
    assert before == ["acp:start", "acp:initialize", "acp:session/new"]
    [taken] = acp_harness.server.taken
    assert (taken["agent_type"], taken["remembers"]) == ("TestAgent", False)
    assert taken["session_config"] == {"agent": "testagent", "takes_run_with": True}
    assert "register_agent_instance" not in events
    assert not [e for e in events if e.startswith("update_agent_instance_status")]
    assert acp_harness.wrapper.message_queue == [("go on", (), "m1")]


def test_acp_writes_what_it_held_back_once_the_row_is_its_own(acp_harness: Any) -> None:
    acp_harness.wrapper._setup()
    acp_harness.settle()

    assert {"instance_metadata": {"acp_session_id": acp._ACP_SESSION_ID}} in (
        acp_harness.vicoa.patches
    )


def test_acp_leaves_quietly_when_the_switch_is_over(acp_harness: Any) -> None:
    acp_harness.server.over = True
    acp_harness.wrapper._install_signal_handlers = lambda: None

    assert acp_harness.wrapper.run() == 0

    assert not acp._INSTANCE_WRITES.intersection(acp_harness.events)
    assert "acp:stop" in acp_harness.events
