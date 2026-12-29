from __future__ import annotations

import asyncio
import contextlib
from typing import Any, AsyncIterator, Callable, Dict, List, Optional, Tuple
from unittest.mock import AsyncMock, MagicMock

import pytest
from claude_agent_sdk import SystemMessage

from _fakes import FakeAsyncVicoaClient
from integrations.headless.antigravity.runner import AntigravityRunner
from integrations.headless.claude_code import InboundUserMessage
from integrations.headless.codex_native import CodexNativeRunner
from integrations.headless.pi_family.runner import PiFamilyRunner
from integrations.headless.pi_family.spec import PI_FAMILY_AGENTS
from integrations.headless.agent_switch import Handoff
from integrations.headless.run_with import RunWith, RunWithInbox, extract_run_with
from test_acp_base_protocol import _SESSION_ID, _build_wrapper


def asks(model: Optional[str] = None, effort: Optional[str] = None) -> Dict[str, Any]:
    picked = {"model": model, "effort": effort}
    return {"run_with": {k: v for k, v in picked.items() if v}}


@pytest.mark.parametrize(
    "metadata",
    [
        None,
        {},
        {"run_with": None},
        {"run_with": "opus"},
        {"run_with": {}},
        {"run_with": {"replaces": {"model": "opus"}}},
        {"run_with": {"model": 5, "effort": ""}},
    ],
)
def test_a_message_that_asks_for_nothing(metadata: Any) -> None:
    assert extract_run_with(metadata) is None


def test_a_message_that_asks_for_a_model_only() -> None:
    assert extract_run_with(asks(model="opus")) == RunWith(model="opus")


def test_the_turn_a_message_starts_gets_what_it_asks_for_once() -> None:
    inbox = RunWithInbox()
    inbox.note("m1", asks(model="opus"))

    assert inbox.starts_own_turn("m1")
    assert inbox.take_for_turn("m1") == RunWith(model="opus")
    assert inbox.take_for_turn("m1") is None


def test_a_message_used_mid_turn_changes_the_next_turn() -> None:
    inbox = RunWithInbox()
    inbox.note("m1", asks(model="opus", effort="low"))
    inbox.note("m2", asks(effort="max"))

    inbox.used_mid_turn("m1")

    assert inbox.take_for_turn("m2") == RunWith(model="opus", effort="max")


def test_a_cancelled_message_changes_nothing() -> None:
    inbox = RunWithInbox()
    inbox.note("m1", asks(model="opus"))

    inbox.drop("m1")

    assert inbox.take_for_turn("m2") is None


def test_a_message_without_an_id_counts_for_the_next_turn() -> None:
    inbox = RunWithInbox()
    inbox.note(None, asks(model="opus"))

    assert inbox.take_for_turn("m2") == RunWith(model="opus")


# ----- Claude -----


def _claude(make_runner: Callable[..., Any], *, reconnects: Any = True) -> Any:
    client = FakeAsyncVicoaClient()
    client.patch_agent_instance = AsyncMock()  # type: ignore[method-assign]
    runner = make_runner(vicoa_client=client)
    runner.model, runner.thinking_effort = "opus", "high"
    runner._reconnect_claude_client = AsyncMock(
        side_effect=reconnects if isinstance(reconnects, list) else None,
        return_value=reconnects,
    )
    runner._send_feedback_message = AsyncMock()
    return runner


async def test_claude_changes_model_and_effort_in_one_reconnect(make_runner) -> None:
    runner = _claude(make_runner)

    await runner._apply_run_with(RunWith("fable", "max"))

    assert (runner.model, runner.thinking_effort) == ("fable", "max")
    runner._reconnect_claude_client.assert_awaited_once()
    runner.vicoa_client.patch_agent_instance.assert_awaited_once_with(
        runner.session_id,
        session_config={
            "model": "fable",
            "current_model": "fable",
            "thinking_effort": "max",
        },
    )
    runner._send_feedback_message.assert_not_awaited()


async def test_claude_does_not_reconnect_for_what_already_runs(make_runner) -> None:
    runner = _claude(make_runner)

    await runner._apply_run_with(RunWith("opus", "high"))

    runner._reconnect_claude_client.assert_not_awaited()


async def test_claude_goes_back_when_it_cannot_change(make_runner) -> None:
    runner = _claude(make_runner, reconnects=[False, True])

    await runner._apply_run_with(RunWith("fable", "max"))

    assert (runner.model, runner.thinking_effort) == ("opus", "high")
    assert runner._reconnect_claude_client.await_count == 2
    runner.vicoa_client.patch_agent_instance.assert_not_awaited()
    runner._send_feedback_message.assert_awaited_once()


async def test_claude_waits_for_a_mode_change_that_is_reconnecting(
    make_runner,
) -> None:
    runner = _claude(make_runner)
    runner._control_command_queue.put_nowait("mode")

    applying = asyncio.create_task(runner._apply_run_with(RunWith("fable")))
    await asyncio.sleep(0.01)
    runner._reconnect_claude_client.assert_not_awaited()

    runner._control_command_queue.get_nowait()
    runner._control_command_queue.task_done()
    await applying
    runner._reconnect_claude_client.assert_awaited_once()


async def test_claude_does_not_merge_a_message_that_asks_for_another_model(
    make_runner,
) -> None:
    runner = _claude(make_runner)
    runner._run_with.note("m3", asks(model="fable"))
    for text, mid in [("a", "m1"), ("b", "m2"), ("c", "m3"), ("d", "m4")]:
        runner._user_message_queue.put_nowait(InboundUserMessage(text, (), mid))

    first = await runner._wait_for_user_input()
    second = await runner._wait_for_user_input()

    assert (first.content, second.content) == ("a\n\nb", "c\n\nd")
    assert second.message_id == "m3"


# ----- one queue, one consumer: Codex, Pi, Antigravity -----


class _RecordingSession:
    needs_sign_in = False

    def __init__(self) -> None:
        self.model: Optional[str] = "old"
        self.effort: Optional[str] = "low"
        self.turns: List[Tuple[str, Optional[str], Optional[str]]] = []
        self.gate = asyncio.Event()
        self.refuses = False

    async def set_model(self, model: str) -> bool:
        if not self.refuses:
            self.model = model
        return not self.refuses

    async def set_thinking_level(self, level: str) -> bool:
        if not self.refuses:
            self.effort = level
        return not self.refuses

    async def settings_changed(self) -> None:
        pass

    async def deliver_user_message(self, text: str, _attachments: tuple = ()) -> None:
        self.turns.append((text, self.model, self.effort))
        if len(self.turns) == 1:
            await self.gate.wait()


def _codex() -> Any:
    runner = CodexNativeRunner.__new__(CodexNativeRunner)
    runner._turn_queue = asyncio.Queue()
    runner._run_with = RunWithInbox()
    runner._handoff = Handoff()
    runner._handed_over = False
    runner._cancelled_message_ids = set()
    runner._pending_by_id = {}
    runner._steer_requested_ids = set()
    runner._steer_in_flight = {}
    runner._patch_session_config = AsyncMock()  # type: ignore[method-assign]
    return runner


def _pi() -> Any:
    return PiFamilyRunner(
        spec=PI_FAMILY_AGENTS["omp"],
        vicoa_api_key="key",
        vicoa_base_url="https://agents.vicoa.ai",
        session_id="sess-1",
        cwd="/work/repo",
        agent_name="omp",
        agent_command="/usr/local/bin/omp",
    )


def _antigravity() -> Any:
    runner = AntigravityRunner.__new__(AntigravityRunner)
    runner._turn_queue = asyncio.Queue()
    runner._run_with = RunWithInbox()
    runner._handoff = Handoff()
    runner._handed_over = False
    runner._cancelled_message_ids = set()
    return runner


@contextlib.asynccontextmanager
async def _consuming(runner: Any) -> AsyncIterator[_RecordingSession]:
    session = _RecordingSession()
    runner.session = session
    runner.running = True
    runner._mark_message_consumed = AsyncMock()
    runner._send_feedback = AsyncMock()
    consumer = asyncio.create_task(runner._consume_user_messages())
    try:
        yield session
    finally:
        runner.running = False
        consumer.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await consumer


async def _until(happened: Callable[[], bool]) -> None:
    async with asyncio.timeout(2):
        while not happened():
            await asyncio.sleep(0.005)


def _queue(runner: Any, text: str, metadata: Optional[Dict[str, Any]] = None) -> None:
    runner._run_with.note(text, metadata)
    runner._turn_queue.put_nowait((text, (), text))


@pytest.mark.parametrize(
    "build,effort",
    [(_codex, "max"), (_pi, "max"), (_antigravity, "low")],
    ids=["codex", "pi", "antigravity"],
)
async def test_the_change_starts_with_the_message_that_asks_for_it(
    build: Callable[[], Any], effort: str
) -> None:
    runner = build()
    async with _consuming(runner) as session:
        _queue(runner, "running")
        await _until(lambda: len(session.turns) == 1)
        _queue(runner, "queued before")
        _queue(runner, "asks", asks("new", "max"))
        _queue(runner, "queued after")
        assert session.model == "old"

        session.gate.set()
        await _until(lambda: len(session.turns) == 3)

    assert session.turns == [
        ("running", "old", "low"),
        ("queued before", "old", "low"),
        ("asks\n\nqueued after", "new", effort),
    ]


@pytest.mark.parametrize("build", [_codex, _pi, _antigravity])
async def test_a_cancelled_message_leaves_the_settings_alone(
    build: Callable[[], Any],
) -> None:
    runner = build()
    async with _consuming(runner) as session:
        _queue(runner, "running")
        await _until(lambda: len(session.turns) == 1)
        _queue(runner, "asks", asks("new", "max"))
        _queue(runner, "after")
        runner._cancelled_message_ids.add("asks")

        session.gate.set()
        await _until(lambda: len(session.turns) == 2)

    assert session.turns[1] == ("after", "old", "low")


@pytest.mark.parametrize("build", [_pi, _antigravity])
async def test_a_refused_change_is_said_and_the_message_still_runs(
    build: Callable[[], Any],
) -> None:
    runner = build()
    async with _consuming(runner) as session:
        session.refuses = True
        _queue(runner, "asks", asks("new"))
        await _until(lambda: len(session.turns) == 1)

    assert session.turns == [("asks", "old", "low")]
    runner._send_feedback.assert_awaited_once()


# ----- ACP -----


def test_acp_leaves_a_message_that_asks_for_another_model_for_the_next_turn() -> None:
    wrapper = _build_wrapper(vicoa_client=MagicMock())
    wrapper.session_id = _SESSION_ID
    order = MagicMock()
    wrapper.send_prompt = order.prompt  # type: ignore[method-assign]
    wrapper._handle_model_control = order.model  # type: ignore[method-assign]
    wrapper._handle_effort_control = order.effort  # type: ignore[method-assign]
    wrapper._run_with.note("m2", asks("new", "max"))
    wrapper.message_queue = [("a", (), "m1"), ("b", (), "m2"), ("c", (), "m3")]

    wrapper._drain_and_dispatch_queue()
    assert [call[0] for call in order.mock_calls] == ["prompt"]
    order.prompt.assert_called_once_with("a", ())

    order.reset_mock()
    wrapper._drain_and_dispatch_queue()
    assert [call[0] for call in order.mock_calls] == ["model", "effort", "prompt"]
    order.model.assert_called_once_with("new", announce=False)
    order.prompt.assert_called_once_with("b\n\nc", ())
    assert wrapper.message_queue == []


# ----- instructions that were changed after the session started -----

_CHANGED = {"new_instructions": True}


_MEMORY = {"new_memory_since": 3}


def _client(**answers: Any) -> MagicMock:
    client = MagicMock()
    for name in ("session_instructions", "memory_changes"):
        setattr(client, name, AsyncMock(**answers))
    return client


def test_new_instructions_wait_for_the_message_that_brings_them() -> None:
    inbox = RunWithInbox()
    inbox.note("m1", _CHANGED)
    inbox.note("m2", asks(model="opus"))
    inbox.used_mid_turn("m1")

    assert inbox.take_for_turn("m2") == RunWith(model="opus", new_instructions=True)


def test_memory_changes_add_up_from_the_oldest_version_it_knows() -> None:
    inbox = RunWithInbox()
    inbox.note("m1", _MEMORY)
    inbox.note("m2", {"new_memory_since": 5})
    inbox.used_mid_turn("m1")

    assert inbox.take_for_turn("m2") == RunWith(memory_since=3)


def test_after_a_compaction_the_next_turn_brings_them_again() -> None:
    inbox = RunWithInbox()
    inbox.compacted()

    assert inbox.take_for_turn("m1") == RunWith(new_instructions=True)
    assert inbox.take_for_turn("m2") is None


async def test_claude_is_told_its_new_instructions_once(make_runner) -> None:
    runner = _claude(make_runner)
    runner.vicoa_client.session_instructions = AsyncMock(return_value="Be brief.")

    await runner._apply_run_with(RunWith(new_instructions=True))

    runner._reconnect_claude_client.assert_not_awaited()
    assert runner.system_prompt == "Be brief."
    first = runner._handoff.prepend_history("go on")
    assert "Be brief." in first and first.endswith("go on")
    assert runner._handoff.prepend_history("thanks") == "thanks"


async def test_claude_goes_on_when_they_cannot_be_read(make_runner) -> None:
    runner = _claude(make_runner)
    runner.system_prompt = "As before."
    runner.vicoa_client.session_instructions = AsyncMock(side_effect=OSError("down"))

    await runner._apply_run_with(RunWith(new_instructions=True))

    assert runner.system_prompt == "As before."
    assert runner._handoff.prepend_history("go on") == "go on"


async def test_claude_is_told_what_changed_in_its_memory(make_runner) -> None:
    runner = _claude(make_runner)
    runner.system_prompt = "As before."
    runner.vicoa_client.memory_changes = AsyncMock(return_value="Added: Short.")

    await runner._apply_run_with(RunWith(memory_since=3))

    runner.vicoa_client.memory_changes.assert_awaited_once_with(runner.session_id, 3)
    runner._reconnect_claude_client.assert_not_awaited()
    assert runner.system_prompt == "As before."
    told = runner._handoff.prepend_history("go on")
    assert "Added: Short." in told and told.endswith("go on")


@pytest.mark.parametrize("folder", ["~/vicoa/agents/scout", "~/work/shop"])
async def test_an_agents_chat_with_claude_hears_them_after_a_compaction(
    make_runner, folder: str
) -> None:
    runner = _claude(make_runner)
    runner.cwd = folder

    await runner._process_sdk_message(
        SystemMessage(subtype="compact_boundary", data={})
    )

    is_chat = "agents" in folder
    assert runner._run_with.take_for_turn("m1") == (
        RunWith(new_instructions=True) if is_chat else None
    )


@pytest.mark.parametrize("build", [_codex, _pi], ids=["codex", "pi"])
async def test_memory_changes_go_ahead_of_the_message(
    build: Callable[[], Any],
) -> None:
    runner = build()
    runner.vicoa_client = _client(return_value="Added: Short.")
    runner.session_id = "sess-1"
    runner.system_prompt = "As before."
    async with _consuming(runner) as session:
        session.gate.set()
        _queue(runner, "go on", _MEMORY)
        await _until(lambda: len(session.turns) == 1)

    [(told, _model, _effort)] = session.turns
    assert "Added: Short." in told and told.endswith("go on")
    assert runner.system_prompt == "As before."
    runner.vicoa_client.memory_changes.assert_awaited_once_with("sess-1", 3)


@pytest.mark.parametrize("build", [_codex, _pi], ids=["codex", "pi"])
async def test_new_instructions_go_ahead_of_the_message(
    build: Callable[[], Any],
) -> None:
    runner = build()
    runner.vicoa_client = MagicMock()
    runner.session_id = "sess-1"
    runner.vicoa_client.session_instructions = AsyncMock(return_value="Be brief.")
    async with _consuming(runner) as session:
        session.gate.set()
        _queue(runner, "go on", _CHANGED)
        await _until(lambda: len(session.turns) == 1)
        _queue(runner, "thanks")
        await _until(lambda: len(session.turns) == 2)

    told, plain = (text for text, _model, _effort in session.turns)
    assert "Be brief." in told and told.endswith("go on")
    assert plain == "thanks"
    assert runner.system_prompt == "Be brief."


@pytest.mark.parametrize("changed", [_CHANGED, _MEMORY])
async def test_antigravity_replaces_what_goes_ahead_of_every_message(
    changed: Dict[str, Any],
) -> None:
    runner = _antigravity()
    runner.vicoa_client = MagicMock()
    runner.session_id = "sess-1"
    runner.vicoa_client.session_instructions = AsyncMock(return_value="Be brief.")
    async with _consuming(runner) as session:
        _queue(runner, "go on", changed)
        await _until(lambda: len(session.turns) == 1)

    assert getattr(session, "system_prompt") == "Be brief."


@pytest.mark.parametrize(
    "changed", [RunWith(new_instructions=True), RunWith(memory_since=3)]
)
def test_acp_replaces_what_goes_ahead_of_every_message(changed: RunWith) -> None:
    client = MagicMock()
    client.session_instructions.return_value = "Be brief."
    wrapper = _build_wrapper(vicoa_client=client)
    wrapper.config.agent_instance_id = "sess-1"
    wrapper.config.system_prompt = "As before."

    wrapper._apply_run_with(changed)
    assert wrapper.config.system_prompt == "Be brief."

    client.session_instructions.side_effect = OSError("down")
    wrapper._apply_run_with(changed)
    assert wrapper.config.system_prompt == "Be brief."
