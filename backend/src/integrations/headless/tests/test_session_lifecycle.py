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
# Marking the end of a turn (protocol/self_archive.py)
# --------------------------------------------------------------------------

_SETTLING_MODULE_BY_HEARTBEAT_MODULE = {
    "integrations.headless.claude_code": "integrations.headless.claude_code",
    "integrations.headless.codex_native": "integrations.headless.codex_app_server",
    "integrations.headless.acp_base": "integrations.headless.acp_base",
    "integrations.headless.pi_family.runner": "integrations.headless.pi_family.session",
    "integrations.headless.antigravity.runner": (
        "integrations.headless.antigravity.session"
    ),
}


def test_every_wrapper_with_a_heartbeat_marks_its_turn_ends():
    """The stamp tells the CLI the agent's archive request will be carried
    out; a wrapper that never marks a turn's end would leave it unanswered."""
    import importlib
    from pathlib import Path

    import integrations

    root = Path(integrations.__file__).parent
    users = {
        ".".join(("integrations", *path.relative_to(root).with_suffix("").parts))
        for path in root.rglob("*.py")
        if "tests" not in path.parts
        and path.name != "heartbeat.py"
        and "SessionHeartbeat(" in path.read_text()
    }
    assert users == set(_SETTLING_MODULE_BY_HEARTBEAT_MODULE)
    for settles in _SETTLING_MODULE_BY_HEARTBEAT_MODULE.values():
        assert "turn_end=" in inspect.getsource(importlib.import_module(settles))


async def test_codex_interrupted_turn_is_not_a_turn_end():
    from unittest.mock import AsyncMock, MagicMock

    from integrations.headless.codex_app_server import CodexAppServerSession

    s = CodexAppServerSession(
        vicoa_client=MagicMock(), instance_id="i", cwd="/tmp", transport=MagicMock()
    )
    s.thread_id = "thread-1"
    s.active_turn_id = "t"
    s._set_status = AsyncMock()
    s._flush_usage = AsyncMock()

    await s._handle_turn_completed({"turn": {"id": "t", "status": "interrupted"}})

    s._set_status.assert_awaited_once_with("AWAITING_INPUT", turn_end=False)


def _pi_session():
    from unittest.mock import AsyncMock, MagicMock

    from integrations.headless.pi_family.session import PiRuntimeSession

    s = PiRuntimeSession.__new__(PiRuntimeSession)
    s._settle_task = None
    s._side_tasks = set()
    s._turn_done = None
    s._mapper = MagicMock()
    s._set_status = AsyncMock()
    s._flush_usage = AsyncMock()
    return s


async def test_pi_settled_turn_is_a_turn_end():
    s = _pi_session()

    await s._settle_turn()

    s._set_status.assert_awaited_once_with("AWAITING_INPUT", turn_end=True)


async def test_pi_turn_settled_by_the_watchdog_is_not_a_turn_end():
    s = _pi_session()

    await s._settle_turn(settled_by_watchdog=True)

    s._set_status.assert_awaited_once_with("AWAITING_INPUT", turn_end=False)


def _acp_prompting():
    import threading

    w = _acp_wrapper()
    w._prompt_cancel_event = threading.Event()
    return w


def test_acp_turn_the_agent_ended_is_a_turn_end():
    assert _acp_prompting()._ended_its_turn("end_turn") is True


@pytest.mark.parametrize("stop_reason", ["max_tokens", "refusal", "cancelled", ""])
def test_acp_turn_cut_short_is_not_a_turn_end(stop_reason: str):
    assert _acp_prompting()._ended_its_turn(stop_reason) is False


def test_acp_cancelled_prompt_is_not_a_turn_end():
    w = _acp_prompting()
    w._prompt_cancel_event.set()

    assert w._ended_its_turn("end_turn") is False


def test_acp_turn_end_goes_on_both_writes():
    w = _acp_wrapper()
    w._awaiting_input_requested_for_message_id = None
    w.last_message_id = "msg-1"
    w.vicoa_client.mark_message_requires_input.return_value = []

    w._set_awaiting_input_state(turn_end=True)

    w.vicoa_client.update_agent_instance_status.assert_called_once_with(
        "inst-1", "AWAITING_INPUT", turn_end=True
    )
    w.vicoa_client.mark_message_requires_input.assert_called_once_with(
        "msg-1", turn_end=True
    )
