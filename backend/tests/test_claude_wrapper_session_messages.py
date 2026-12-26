"""Terminal Claude: another session's message waits while a prompt is on screen.

The wrapper types queued messages into the terminal. With a permission prompt
open, typing would dismiss or confirm it.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import pytest

from integrations.cli_wrappers.claude_code import wrapper as wrapper_module
from integrations.cli_wrappers.claude_code.messaging.input_request_manager import (
    InputRequestManager,
)
from integrations.cli_wrappers.claude_code.messaging.queue_manager import MessageQueue
from integrations.cli_wrappers.claude_code.wrapper import ClaudeWrapper
from protocol.session_messages import format_session_message

REPORT = format_session_message(
    "11111111-2222-3333-4444-555555555555", "Review", "Done."
)
INTERRUPT = '{"type":"control","setting":"interrupt"}'


class _State:
    def __init__(self) -> None:
        self.pending_permission_options: dict[str, str] = {}

    def clear_pending_permission_options(self) -> None:
        self.pending_permission_options = {}

    def clear_prompt_timing(self) -> None: ...

    def clear_prompt_signature(self) -> None: ...


@pytest.fixture
def wrapper(monkeypatch: pytest.MonkeyPatch) -> ClaudeWrapper:
    monkeypatch.setattr(wrapper_module.time, "sleep", lambda _s: None)
    w = ClaudeWrapper.__new__(ClaudeWrapper)
    w.log = lambda *_a, **_k: None  # type: ignore[method-assign]
    w.message_queue = MessageQueue()
    w.session_state = _State()  # type: ignore[assignment]
    w.pty_manager = MagicMock()
    w.terminal_buffer = MagicMock()
    w.reset_handler = MagicMock()
    w.reset_handler.check_for_reset_command.return_value = False
    w.message_processor = MagicMock(pending_input_message_id=None)
    w._candidate_signature = None
    w._last_prompt_check_time = 0.0
    manager = InputRequestManager.__new__(InputRequestManager)
    manager.message_queue = w.message_queue
    manager.log = w.log
    manager.pty_manager = w.pty_manager
    manager.message_processor = w.message_processor
    manager._send_feedback_message = MagicMock()  # type: ignore[method-assign]
    w.input_request_manager = manager
    return w


def _typed(wrapper: ClaudeWrapper) -> list[bytes]:
    pty: Any = wrapper.pty_manager
    return [call.args[0] for call in pty.write_to_pty.call_args_list]


def test_report_waits_for_the_prompt_and_then_arrives(
    wrapper: ClaudeWrapper,
) -> None:
    wrapper.session_state.pending_permission_options = {"Yes": "1", "No": "2"}
    wrapper.message_queue.append(REPORT)

    assert not wrapper._has_message_to_type()
    wrapper._process_queued_message()
    assert _typed(wrapper) == []

    wrapper.message_queue.append("Yes")
    assert wrapper._has_message_to_type()
    wrapper._process_queued_message()
    assert _typed(wrapper) == [b"1", b"\r"]

    wrapper._process_queued_message()
    assert _typed(wrapper)[2:] == [REPORT.encode(), b"\r"]


def test_a_prompt_seen_but_not_yet_reported_also_holds_it(
    wrapper: ClaudeWrapper,
) -> None:
    wrapper._candidate_signature = "permission:Run it?:Yes|No"
    wrapper.message_queue.append(REPORT)

    assert not wrapper._has_message_to_type()


def test_prompt_checks_go_on_while_a_report_is_held(
    wrapper: ClaudeWrapper,
) -> None:
    """Otherwise a prompt answered at the keyboard would hold it for good."""
    wrapper.session_state.pending_permission_options = {"Yes": "1"}
    wrapper.message_processor.pending_input_message_id = "m-1"
    assert not wrapper._should_check_for_prompts()

    wrapper.message_queue.append(REPORT)
    assert wrapper._should_check_for_prompts()


def test_control_json_in_a_report_is_text(wrapper: ClaudeWrapper) -> None:
    report = f"{REPORT}\nIt sends {INTERRUPT}"
    wrapper.message_queue.append(report)

    wrapper._process_queued_message()

    assert _typed(wrapper) == [report.encode(), b"\r"]


def test_stop_drops_what_the_user_queued_and_keeps_the_report(
    wrapper: ClaudeWrapper,
) -> None:
    wrapper.message_queue.append("and another thing")
    wrapper.message_queue.append(REPORT)

    assert wrapper.input_request_manager._handle_control_command(INTERRUPT)

    assert wrapper.message_queue.popleft() == REPORT
    assert wrapper.message_queue.is_empty()


def test_the_agent_knows_its_session_id(
    wrapper: ClaudeWrapper, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(wrapper_module, "find_claude_cli", lambda: "/bin/claude")
    monkeypatch.setattr(wrapper_module, "pinned_build_env", lambda *_a: {})
    wrapper.config = SimpleNamespace(  # type: ignore[assignment]
        agent_instance_id="session-1",
        is_resuming=False,
        permission_mode=None,
        dangerously_skip_permissions=False,
    )

    wrapper._start_claude_pty()

    pty: Any = wrapper.pty_manager
    env = pty.create_pty.call_args.args[1]
    assert env["VICOA_AGENT_INSTANCE_ID"] == "session-1"
