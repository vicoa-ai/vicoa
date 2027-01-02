"""How an ACP turn that fails, or times out, leaves the session.

The server sets a session working (ACTIVE) on every agent message that doesn't
ask for input, and waiting (AWAITING_INPUT) when a message is marked as asking
for it with nothing from the user after it. ``FakeServer`` keeps the status by
those rules, so each test reads the status a client would show.
"""

from __future__ import annotations

import subprocess
import sys
from types import SimpleNamespace
from typing import Any, Dict, List, Tuple
from unittest.mock import MagicMock

import pytest

from integrations.headless.acp_base import ACPWrapperBase
from integrations.headless.acp_client import ACPClient, ACPError, ACPTimeoutError
from test_acp_base_protocol import _SESSION_ID, _build_wrapper, _response


class FakeServer:
    """Records the runner's calls in order and keeps the session status."""

    def __init__(self) -> None:
        self.calls: List[Tuple[str, str]] = []
        self.status = "ACTIVE"
        self.returned_on_request_input: List[Dict[str, Any]] = []
        self._next_id = 0

    def send_message(
        self, *, content: str, requires_user_input: bool = False, **_: Any
    ):
        self._next_id += 1
        message_id = f"agent-{self._next_id}"
        self.calls.append(("message", content))
        self.status = "AWAITING_INPUT" if requires_user_input else "ACTIVE"
        return SimpleNamespace(message_id=message_id, queued_user_messages=[])

    def update_agent_instance_status(
        self, instance_id: str, status: str, *, turn_end: bool = False
    ) -> Dict[str, Any]:
        self.calls.append(("status", status))
        self.status = status
        return {}

    def mark_message_requires_input(
        self, message_id: str, *, turn_end: bool = False
    ) -> List[Dict[str, Any]]:
        self.calls.append(("request_input", message_id))
        returned, self.returned_on_request_input = self.returned_on_request_input, []
        if not returned:
            self.status = "AWAITING_INPUT"
        return returned

    def mark_message_consumed(self, message_id: str, *, steered: bool = False) -> None:
        self.calls.append(("consumed", message_id))

    def message_id_of(self, content_start: str) -> str:
        """The id the server gave the agent message starting with this text."""
        messages = [content for kind, content in self.calls if kind == "message"]
        index = next(i for i, c in enumerate(messages) if c.startswith(content_start))
        return f"agent-{index + 1}"

    def index_of(self, kind: str, start: str = "") -> int:
        return next(
            i
            for i, (k, value) in enumerate(self.calls)
            if k == kind and value.startswith(start)
        )


def _runner(server: FakeServer) -> ACPWrapperBase:
    wrapper = _build_wrapper(vicoa_client=server)  # type: ignore[arg-type]
    wrapper.session_id = _SESSION_ID
    # The agent said something earlier in the session, so there is an older
    # message the wait could be put on.
    wrapper.last_message_id = server.send_message(content="Looking at it.").message_id
    return wrapper


def _dead_agent_client() -> ACPClient:
    """An ACP client whose agent process has exited: writing to it is EPIPE."""
    process = subprocess.Popen(
        [sys.executable, "-c", ""],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    process.wait()
    client = ACPClient(command=["agent"], cwd=".")
    client.process = process
    client.running = True
    return client


def _fail_with_rpc_error(wrapper: ACPWrapperBase) -> None:
    wrapper.acp = MagicMock()
    wrapper.acp.send_request.return_value = _response(
        error={"code": -32603, "message": "Internal error"}
    )


def _fail_with_timeout(wrapper: ACPWrapperBase) -> None:
    wrapper.acp = MagicMock()
    wrapper.acp.send_request.side_effect = ACPTimeoutError(
        "Request 5 (session/prompt) timed out after 1800s", request_id=5
    )


def _fail_with_broken_pipe(wrapper: ACPWrapperBase) -> None:
    wrapper.acp = _dead_agent_client()


@pytest.mark.parametrize(
    ("fail", "says"),
    [
        (_fail_with_rpc_error, "Prompt failed: ACP Error -32603: Internal error"),
        (_fail_with_timeout, "testagent has sent nothing for 60 minutes"),
        (_fail_with_broken_pipe, "Prompt failed: Failed to write message: [Errno 32]"),
    ],
    ids=["rpc-error", "timeout", "broken-pipe"],
)
def test_a_failed_turn_says_so_and_then_waits_for_input(fail: Any, says: str) -> None:
    server = FakeServer()
    wrapper = _runner(server)
    fail(wrapper)

    wrapper._run_prompt_request("do something")

    failure = server.index_of("message", says)
    wait = server.index_of("request_input")
    assert failure < wait, server.calls
    assert server.calls[wait] == ("request_input", server.message_id_of(says))
    assert server.status == "AWAITING_INPUT", server.calls


def test_the_broken_pipe_is_the_agent_process_being_gone() -> None:
    client = _dead_agent_client()

    with pytest.raises(ACPError, match=r"\[Errno 32\] Broken pipe"):
        client.send_request("session/prompt", {}, timeout=1)


def test_an_interrupted_turn_sends_no_failure_message() -> None:
    server = FakeServer()
    wrapper = _runner(server)
    wrapper.acp = MagicMock()
    wrapper.acp.send_request.side_effect = ACPError(
        "Request 5 (session/prompt) interrupted locally"
    )
    wrapper._prompt_cancel_event.set()

    wrapper._run_prompt_request("do something")

    assert [kind for kind, _ in server.calls] == [
        "message",
        "status",
        "request_input",
    ]
    assert server.status == "AWAITING_INPUT"


def test_a_message_sent_during_the_failed_turn_runs_next_once() -> None:
    """It came over the socket while the turn ran; the wait hands it back too."""
    server = FakeServer()
    wrapper = _runner(server)
    _fail_with_rpc_error(wrapper)
    queued = {
        "id": "user-7",
        "content": "are you still there?",
        "sender_type": "USER",
        "message_metadata": {"queue": {"status": "queued"}},
    }
    wrapper._on_ws_user_message(queued)
    server.returned_on_request_input = [queued]
    wrapper._prompt_in_flight = True

    wrapper._run_prompt_request("do something")
    prompted: List[Tuple[str, Any]] = []
    wrapper.send_prompt = lambda text, atts=(): prompted.append((text, atts))  # type: ignore[method-assign]
    for _ in range(3):
        wrapper._drain_and_dispatch_queue()

    assert prompted == [("are you still there?", ())]
    assert ("consumed", "user-7") in server.calls


def _late_chunk(wrapper: ACPWrapperBase, text: str) -> None:
    wrapper._handle_session_update(
        {
            "sessionId": _SESSION_ID,
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": text},
            },
        }
    )
    # What the event loop's idle flush does once the stream pauses.
    wrapper._flush_assistant_chunk_buffer(end_segment=False)


def test_a_timed_out_turn_that_answers_later_ends_waiting_for_input() -> None:
    server = FakeServer()
    wrapper = _runner(server)
    _fail_with_timeout(wrapper)
    wrapper._run_prompt_request("do something")
    assert server.status == "AWAITING_INPUT"

    _late_chunk(wrapper, "Done after all: the tests pass.")
    assert server.status == "ACTIVE"
    wrapper._handle_late_acp_response(5, _response(result={"stopReason": "end_turn"}))

    assert server.status == "AWAITING_INPUT", server.calls
    assert server.calls[-1] == (
        "request_input",
        server.message_id_of("Done after all"),
    )


def test_output_still_buffered_at_the_late_answer_goes_out_first() -> None:
    server = FakeServer()
    wrapper = _runner(server)
    _fail_with_timeout(wrapper)
    wrapper._run_prompt_request("do something")
    wrapper._append_assistant_chunk("The last words.")

    wrapper._handle_late_acp_response(5, _response(result={"stopReason": "end_turn"}))

    assert server.calls[-1] == ("request_input", server.message_id_of("The last"))
    assert server.status == "AWAITING_INPUT"


@pytest.mark.parametrize(
    "late_id, newer_prompt",
    [(6, False), (5, True)],
    ids=["another-request", "after-a-newer-prompt"],
)
def test_a_late_answer_that_is_not_the_timed_out_turns_is_left_alone(
    late_id: int, newer_prompt: bool
) -> None:
    server = FakeServer()
    wrapper = _runner(server)
    _fail_with_timeout(wrapper)
    wrapper._run_prompt_request("do something")
    if newer_prompt:
        wrapper._prepare_for_new_prompt()
    _late_chunk(wrapper, "Working on the next one.")
    calls_before = list(server.calls)

    wrapper._handle_late_acp_response(
        late_id, _response(result={"stopReason": "end_turn"})
    )

    assert server.calls == calls_before
    assert server.status == "ACTIVE"


def test_the_client_names_the_request_that_timed_out() -> None:
    process = subprocess.Popen(
        [
            sys.executable,
            "-c",
            "import sys, time; sys.stdin.readline(); time.sleep(30)",
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    client = ACPClient(command=["agent"], cwd=".")
    client.process = process
    client.running = True
    try:
        with pytest.raises(ACPTimeoutError) as raised:
            client.send_request("session/prompt", {}, timeout=0.3)
    finally:
        process.kill()
        process.wait()

    assert raised.value.request_id == 1
    assert 1 in client._timed_out_response_ids
