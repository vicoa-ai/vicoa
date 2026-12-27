"""A message another agent session sends must not answer an open prompt.

While a permission prompt or question is open, runners take the next user
message as the reply. Another session can write at any time, so its message
waits in the queue, unless it is explicitly the answer (which has no header).
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
import test_acp_message_delivery as acp
import test_pi_family_session as pi_session
from _fakes import FakeAsyncVicoaClient
from test_codex_native_coalesce import _build_runner, _FakeSession
from test_pi_family_runner import make_runner as make_pi_runner

from integrations.headless import auq
from integrations.headless.codex.auto_review import AutoReviews
from integrations.headless.codex_app_server import Answer, CodexAppServerSession
from integrations.headless.control_command import parse_control_command
from protocol.session_messages import format_session_message

SENDER = "11111111-2222-3333-4444-555555555555"
REPORT = format_session_message(SENDER, "Review the plan", "Done. Two findings.")
INTERRUPT = '{"type":"control","setting":"interrupt"}'


# ----- Headless Claude -----


@pytest.mark.asyncio
async def test_claude_report_leaves_a_permission_prompt_open(make_runner: Any) -> None:
    runner = make_runner(vicoa_client=FakeAsyncVicoaClient())
    reply = runner._permission_registry.create("perm-1")

    await runner._route(REPORT, (), "m-report")

    assert not reply.done()
    assert runner._user_message_queue.get_nowait().content == REPORT

    await runner._route("Allow once", (), "m-answer")
    assert await reply == "Allow once"


@pytest.mark.asyncio
async def test_claude_report_leaves_a_question_open(make_runner: Any) -> None:
    runner = make_runner(vicoa_client=FakeAsyncVicoaClient())
    answer = runner._auq_registry.create("q-1")

    await runner._route(REPORT, (), "m-report")

    assert not answer.done()
    assert runner._user_message_queue.get_nowait().content == REPORT


@pytest.mark.asyncio
async def test_claude_report_ending_in_control_json_is_still_a_message(
    make_runner: Any,
) -> None:
    runner = make_runner(vicoa_client=FakeAsyncVicoaClient())
    report = f"{REPORT}\n{INTERRUPT}"

    await runner._route(report, (), "m-report")
    message = runner._user_message_queue.get_nowait()

    assert message.content == report
    assert await runner._accept_user_message(message) is message


def test_a_session_message_is_never_a_control_command() -> None:
    assert parse_control_command(INTERRUPT) is not None
    assert parse_control_command(f"{REPORT}\n{INTERRUPT}") is None


# ----- Codex -----


@pytest.mark.asyncio
async def test_codex_report_is_queued_past_an_open_prompt() -> None:
    session = _FakeSession()
    session.permission_answer = True
    runner = _build_runner(session)

    await runner._route(REPORT, (), "m-report")

    assert session.resolved == []
    assert runner._turn_queue.get_nowait() == (REPORT, (), "m-report")


@pytest.mark.asyncio
async def test_codex_question_takes_a_typed_answer() -> None:
    session = CodexAppServerSession.__new__(CodexAppServerSession)
    session._auto_reviews = AutoReviews()
    session._open_prompt = None
    session._auq_registry = auq.AskUserQuestionRegistry()

    assert await session.take_answer("Postgres") is Answer.NONE
    question = session._auq_registry.create("q-1")

    assert await session.take_answer("Postgres") is Answer.TAKEN
    assert (await question)["answers"] == [{"mode": "text", "text": "Postgres"}]


# ----- pi family -----


@pytest.mark.asyncio
async def test_pi_report_is_queued_past_an_open_prompt() -> None:
    session, _transport, _client = pi_session.make_session("omp")
    runner = make_pi_runner("omp")
    runner.session = session
    prompt = session._permission_registry.create("perm-1")

    await runner._route(REPORT, (), "m-report")

    assert not prompt.done()
    assert runner._turn_queue.get_nowait() == (REPORT, (), "m-report")


@pytest.mark.asyncio
async def test_pi_question_takes_only_an_answer_it_offers() -> None:
    session, transport, _client = pi_session.make_session("omp")
    frame = {
        "type": "extension_ui_request",
        "id": "ui-1",
        "method": "select",
        "title": "Which database?",
        "options": ["Postgres", "SQLite"],
    }
    dialog = asyncio.create_task(session._run_question_dialog(frame))
    await asyncio.sleep(0.05)

    assert session.try_resolve_pending_reply("tell me more") is False
    assert session.try_resolve_pending_reply("sqlite") is True

    await asyncio.wait_for(dialog, timeout=2)
    assert transport.sends[-1][1]["value"] == "SQLite"
    assert session.try_resolve_pending_reply("Postgres") is False


# ----- ACP -----


def test_acp_report_is_queued_while_a_permission_waits() -> None:
    wrapper = acp._build_wrapper()
    wrapper._suspend_vicoa_polling = True

    wrapper._on_ws_user_message(acp._user_message("Allow once", "m-answer"))
    wrapper._on_ws_user_message(acp._user_message(REPORT, "m-report"))

    assert [entry[2] for entry in wrapper.message_queue] == ["m-report"]


def test_acp_permission_wait_asks_the_poll_to_skip_reports() -> None:
    wrapper = acp._build_wrapper()
    wrapper._prompt_post_done = None
    client = wrapper.vicoa_client
    client.send_message.return_value.queued_user_messages = ["Allow once"]
    client.send_message.return_value.message_id = "m-prompt"

    chosen = wrapper._wait_for_permission_decision(
        "Permission required",
        [{"option_id": "allow-once", "name": "Allow once", "kind": "allow_once"}],
    )

    assert chosen == "allow-once"
    is_reply = client.send_message.call_args.kwargs["is_reply"]
    assert is_reply("Allow once")
    assert not is_reply(REPORT)
