"""A wrapper must stop itself when its session is closed elsewhere.

Archiving/closing a session from the web or app broadcasts an ``instance-update``
frame over the session's WebSocket. Before this, the WebSocket migration had
dropped the terminate handling the old SSE path carried, so archiving marked the
row terminal but left the agent running in the background — the source of the
accumulated zombie sessions.

These tests pin the decision function. The per-wrapper wiring (setting
``running = False`` / cancelling the task) is asserted structurally so a rename
can't quietly unwire it.
"""

from __future__ import annotations

import inspect
from typing import Any

import pytest

from integrations.headless.session_lifecycle import (
    WRAPPER_STOP_STATUSES,
    instance_update_requests_stop,
)


@pytest.mark.parametrize(
    "status", ["COMPLETED", "FAILED", "KILLED", "DISCONNECTED", "DELETED"]
)
def test_terminal_status_requests_stop(status: str):
    assert instance_update_requests_stop({"status": status}) is True


@pytest.mark.parametrize("status", ["ACTIVE", "AWAITING_INPUT", "STARTING", "REVIEWED"])
def test_live_status_does_not_request_stop(status: str):
    # The wrapper's own transitions -- including the AWAITING_INPUT it writes on
    # resume -- must never trip the stop.
    assert instance_update_requests_stop({"status": status}) is False


def test_matching_is_case_insensitive():
    assert instance_update_requests_stop({"status": "completed"}) is True


@pytest.mark.parametrize(
    "body", [{}, {"status": None}, {"status": ""}, "nonsense", None]
)
def test_malformed_bodies_do_not_request_stop(body):
    assert instance_update_requests_stop(body) is False


def test_stop_set_matches_the_backend_terminal_set():
    # Guards against drift from the backend's canonical terminal set.
    from backend.db.queries import _TERMINAL_STATUSES

    assert WRAPPER_STOP_STATUSES == {s.value for s in _TERMINAL_STATUSES}


# --------------------------------------------------------------------------
# Wiring: each wrapper must actually watch instance updates and stop
# --------------------------------------------------------------------------


def test_acp_base_watches_instance_updates_and_stops():
    from integrations.headless import acp_base

    start_src = inspect.getsource(acp_base.ACPWrapperBase._start_ws_client)
    assert "on_instance_update=" in start_src

    handler = inspect.getsource(acp_base.ACPWrapperBase._on_ws_instance_update)
    assert "instance_update_requests_stop" in handler
    assert "self.running = False" in handler


@pytest.mark.parametrize(
    "module_name",
    ["integrations.headless.claude_code", "integrations.headless.codex_native"],
)
def test_async_wrappers_watch_instance_updates_and_stop(module_name: str):
    import importlib

    src = inspect.getsource(importlib.import_module(module_name))
    assert "on_instance_update=" in src
    assert "instance_update_requests_stop" in src
    # The async stop path sets running False and cancels the main task.
    assert "self.running = False" in src
    assert ".cancel()" in src


# --------------------------------------------------------------------------
# The stop guard: a stopping wrapper must not re-open the row it was closing
# --------------------------------------------------------------------------


def _acp_wrapper():
    """A bare ACP wrapper with just the fields _set_agent_status touches."""
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    from integrations.headless.acp_base import ACPWrapperBase

    w = ACPWrapperBase.__new__(ACPWrapperBase)
    w.log = lambda *_a, **_k: None
    w.vicoa_client = MagicMock()
    w.config = SimpleNamespace(agent_instance_id="inst-1", agent_type="opencode")
    w._stopping = False
    return w


def test_acp_status_write_suppressed_while_stopping():
    """A racing in-flight turn calling AWAITING_INPUT after the session was
    archived would otherwise re-open it."""
    w = _acp_wrapper()
    w._stopping = True

    w._set_agent_status("AWAITING_INPUT")

    w.vicoa_client.update_agent_instance_status.assert_not_called()


def test_acp_terminal_status_still_written_while_stopping():
    """The wrapper's own terminal write on shutdown must still go through."""
    w = _acp_wrapper()
    w._stopping = True

    w._set_agent_status("COMPLETED")

    w.vicoa_client.update_agent_instance_status.assert_called_once()


def test_acp_status_write_normal_when_not_stopping():
    w = _acp_wrapper()

    w._set_agent_status("AWAITING_INPUT")

    w.vicoa_client.update_agent_instance_status.assert_called_once()


# --------------------------------------------------------------------------
# Archiving the session at the end of the turn (protocol/self_archive.py)
# --------------------------------------------------------------------------


_REQUESTED = {"t": "instance-update", "instance_metadata": {"archive_after_turn": True}}


class _ArchivingClient:
    def __init__(self, archived: bool = True, error: Exception | None = None) -> None:
        self.archived = archived
        self.error = error
        self.calls: list[str] = []

    async def archive_if_requested(self, instance_id: str) -> bool:
        return self.archive_sync(instance_id)

    def archive_sync(self, instance_id: str) -> bool:
        self.calls.append(instance_id)
        if self.error is not None:
            raise self.error
        return self.archived


def _client(**kwargs: Any) -> Any:
    return _ArchivingClient(**kwargs)


def _tracker():
    from integrations.headless.session_lifecycle import ArchiveAfterTurn

    stopped: list[bool] = []
    return ArchiveAfterTurn(on_archived=lambda: stopped.append(True)), stopped


async def test_archive_after_turn_does_nothing_unless_asked():
    tracker, stopped = _tracker()
    client = _client()
    tracker.observe({"t": "instance-update", "instance_metadata": {"usage": {}}})

    assert await tracker.archive(client, "inst-1") is False
    assert client.calls == []
    assert stopped == []


async def test_archive_after_turn_archives_and_stops_once_asked():
    tracker, stopped = _tracker()
    client = _client()
    tracker.observe(_REQUESTED)

    assert await tracker.archive(client, "inst-1") is True
    assert client.calls == ["inst-1"]
    assert stopped == [True]


async def test_a_later_frame_without_the_flag_doesnt_clear_it():
    tracker, _ = _tracker()
    client = _client()
    tracker.observe(_REQUESTED)
    tracker.observe({"t": "instance-update", "instance_metadata": None})

    assert await tracker.archive(client, "inst-1") is True


async def test_a_withdrawn_request_leaves_the_session_open_and_is_not_retried():
    tracker, stopped = _tracker()
    client = _client(archived=False)
    tracker.observe(_REQUESTED)

    assert await tracker.archive(client, "inst-1") is False
    assert await tracker.archive(client, "inst-1") is False
    assert client.calls == ["inst-1"]
    assert stopped == []


async def test_a_failed_archive_leaves_the_turn_to_settle():
    tracker, stopped = _tracker()
    client = _client(error=RuntimeError("server down"))
    tracker.observe(_REQUESTED)

    assert await tracker.archive(client, "inst-1") is False
    assert stopped == []


def test_archive_after_turn_sync():
    tracker, stopped = _tracker()
    client = _client()
    client.archive_if_requested = client.archive_sync
    tracker.observe(_REQUESTED)

    assert tracker.archive_sync(client, "inst-1") is True
    assert stopped == [True]


@pytest.mark.parametrize(
    "module_name",
    [
        "integrations.headless.claude_code",
        "integrations.headless.codex_native",
        "integrations.headless.acp_base",
        "integrations.headless.pi_family.runner",
        "integrations.headless.antigravity.runner",
    ],
)
def test_wrappers_watch_for_the_request_and_say_they_honour_it(module_name: str):
    """Either half alone leaves the agent's request unanswered, or refused by the CLI."""
    import importlib

    src = inspect.getsource(importlib.import_module(module_name))
    assert "self._archive_after_turn.observe(body)" in src
    assert "instance_metadata=ARCHIVE_AFTER_TURN_SUPPORTED" in src


def test_terminal_wrappers_keep_running_when_archived():
    """`vicoa session archive` archives a terminal session at once, relying
    on its wrapper not stopping when that happens."""
    import importlib

    for name in (
        "integrations.cli_wrappers.claude_code.wrapper",
        "integrations.cli_wrappers.claude_code.claude_wrapper_v2_0",
    ):
        src = inspect.getsource(importlib.import_module(name))
        assert "instance_update_requests_stop" not in src
        assert 'source="terminal"' in src


@pytest.mark.parametrize(
    "module_name",
    [
        "integrations.headless.codex_native",
        "integrations.headless.pi_family.runner",
        "integrations.headless.antigravity.runner",
    ],
)
def test_runners_hand_the_request_to_their_session(module_name: str):
    import importlib

    src = inspect.getsource(importlib.import_module(module_name))
    assert "archive_after_turn=self._archive_after_turn" in src


# The turn-end hook in each wrapper


def _codex_session(requested: bool):
    from unittest.mock import AsyncMock

    from integrations.headless.codex_app_server import CodexAppServerSession

    tracker, stopped = _tracker()
    if requested:
        tracker.observe(_REQUESTED)
    s = CodexAppServerSession.__new__(CodexAppServerSession)
    s.vicoa_client = _client()
    s.instance_id = "inst-1"
    s.stopping = False
    s.archive_after_turn = tracker
    s._turn_completed = None
    s._set_status = AsyncMock()
    s._flush_usage = AsyncMock()
    s._send_error_to_vicoa = AsyncMock()
    return s, stopped


async def test_codex_completed_turn_archives_instead_of_settling():
    s, stopped = _codex_session(requested=True)

    await s._handle_turn_completed({"turn": {"id": "t", "status": "completed"}})

    s._set_status.assert_not_called()
    assert stopped == [True]


async def test_codex_interrupted_turn_settles_as_usual():
    s, stopped = _codex_session(requested=True)

    await s._handle_turn_completed({"turn": {"id": "t", "status": "interrupted"}})

    s._set_status.assert_awaited_once_with("AWAITING_INPUT")
    assert s.vicoa_client.calls == []
    assert stopped == []


def _pi_session(requested: bool):
    from unittest.mock import AsyncMock, MagicMock

    from integrations.headless.pi_family.session import PiRuntimeSession

    tracker, stopped = _tracker()
    if requested:
        tracker.observe(_REQUESTED)
    s = PiRuntimeSession.__new__(PiRuntimeSession)
    s.vicoa_client = _client()
    s.instance_id = "inst-1"
    s.stopping = False
    s.archive_after_turn = tracker
    s._settle_task = None
    s._turn_done = None
    s._mapper = MagicMock()
    s._set_status = AsyncMock()
    s._flush_usage = AsyncMock()
    return s, stopped


async def test_pi_completed_turn_archives_instead_of_settling():
    s, stopped = _pi_session(requested=True)

    await s._settle_turn()

    s._set_status.assert_not_called()
    assert stopped == [True]


async def test_pi_turn_settled_by_the_watchdog_is_not_archived():
    s, stopped = _pi_session(requested=True)

    await s._settle_turn(settled_by_watchdog=True)

    s._set_status.assert_awaited_once_with("AWAITING_INPUT")
    assert stopped == []


def _acp_with_request(requested: bool):
    from integrations.headless.session_lifecycle import ArchiveAfterTurn

    w = _acp_wrapper()
    w._prompt_cancel_event = __import__("threading").Event()
    w._archive_after_turn = ArchiveAfterTurn(on_archived=w._stop_wrapper)
    w.running = True
    w.vicoa_client.archive_if_requested.return_value = True
    if requested:
        w._archive_after_turn.observe(_REQUESTED)
    return w


def test_acp_turn_the_agent_ended_archives_and_stops():
    w = _acp_with_request(requested=True)

    assert w._archive_if_requested("end_turn") is True
    w.vicoa_client.archive_if_requested.assert_called_once_with("inst-1")
    assert w._stopping is True and w.running is False


@pytest.mark.parametrize("stop_reason", ["max_tokens", "refusal", "cancelled"])
def test_acp_turn_cut_short_is_not_archived(stop_reason: str):
    w = _acp_with_request(requested=True)

    assert w._archive_if_requested(stop_reason) is False
    w.vicoa_client.archive_if_requested.assert_not_called()


def test_acp_cancelled_prompt_is_not_archived():
    w = _acp_with_request(requested=True)
    w._prompt_cancel_event.set()

    assert w._archive_if_requested("end_turn") is False
    w.vicoa_client.archive_if_requested.assert_not_called()


async def test_claude_autonomous_close_archives_instead_of_settling():
    from unittest.mock import AsyncMock

    from integrations.headless.claude_code import HeadlessClaudeRunner

    tracker, stopped = _tracker()
    tracker.observe(_REQUESTED)
    r = HeadlessClaudeRunner.__new__(HeadlessClaudeRunner)
    r.vicoa_client = _client()
    r.session_id = "inst-1"
    r._stopping = False
    r._archive_after_turn = tracker
    r._open_turns = []
    r._pending_background_tasks = set()
    r._settle_turn_end = AsyncMock()

    await r._settle_after_autonomous_turn()

    r._settle_turn_end.assert_not_called()
    assert stopped == [True]
