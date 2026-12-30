"""Permissions on a codex session: what codex is told, and how its questions
reach the user and come back."""

from __future__ import annotations

import asyncio
from typing import Any, Dict, List

import pytest
from _fakes import FakeAsyncVicoaClient
from test_codex_app_server import _wait_until
from test_codex_commands import THREAD, Handler, _Codex, _texts, _with_session

from integrations.headless.codex_app_server import Answer, CodexAppServerSession

pytestmark = pytest.mark.asyncio

_PROFILES = [":read-only", ":workspace", ":danger-full-access", "docs"]
_ASK = {
    "permissions": ":workspace",
    "approvalPolicy": "on-request",
    "approvalsReviewer": "user",
}
_FULL = {
    "permissions": ":danger-full-access",
    "approvalPolicy": "never",
    "approvalsReviewer": "user",
}


def _handlers(**config: Any) -> Dict[str, Handler]:
    """A current codex, with ``config`` in its config.toml."""

    def start_thread(params: Dict[str, Any]) -> Dict[str, Any]:
        thread = f"{THREAD}-ephemeral" if params.get("ephemeral") else THREAD
        return {
            "thread": {"id": thread},
            "model": "gpt-5.5",
            "approvalPolicy": "untrusted",
            "approvalsReviewer": "user",
            "sandbox": {"type": "readOnly"},
        }

    return {
        "config/read": lambda _params: {"config": config},
        "permissionProfile/list": lambda _params: {
            "data": [{"id": name, "allowed": True} for name in _PROFILES]
        },
        "thread/start": start_thread,
        "thread/resume": lambda params: {"thread": {"id": params["threadId"]}},
    }


def _finish_turns_at_once(codex: _Codex) -> None:
    def start_turn(_params: Dict[str, Any]) -> Dict[str, Any]:
        turn_id = f"turn-{len(codex.sent('turn/start'))}"
        codex.turn_completed(turn_id)
        return {"turn": {"id": turn_id}}

    codex.handlers["turn/start"] = start_turn


def _permissions_in(params: Dict[str, Any]) -> Dict[str, Any]:
    keys = ("permissions", "sandbox", "sandboxPolicy")
    return {k: v for k, v in params.items() if k in keys or k.startswith("approv")}


# --- What codex is told ------------------------------------------------------


async def test_every_turn_states_the_mode_so_full_access_switches_back() -> None:
    async def scenario(codex, session, _client) -> None:
        _finish_turns_at_once(codex)
        assert _permissions_in(codex.sent("thread/start")[0]) == _ASK
        await session.on_user_message("one")
        assert session.change_permission_mode("bypassPermissions")
        await session.on_user_message("two")
        assert session.change_permission_mode("default")
        await session.on_user_message("three")
        turns = codex.sent("turn/start")
        assert [_permissions_in(turn) for turn in turns] == [_ASK, _FULL, _ASK]

    await _with_session(scenario, handlers=_handlers())


async def test_resuming_states_the_mode_too() -> None:
    async def scenario(codex, _session, _client) -> None:
        (resumed,) = codex.sent("thread/resume")
        assert _permissions_in(resumed) == _ASK
        assert codex.sent("thread/start") == []

    await _with_session(
        scenario, handlers=_handlers(), thread_id="thread-old", permission_mode=None
    )


async def test_the_users_config_is_left_alone_and_can_be_gone_back_to() -> None:
    async def scenario(codex, session, _client) -> None:
        _finish_turns_at_once(codex)
        assert _permissions_in(codex.sent("thread/start")[0]) == {}
        session.change_permission_mode("bypassPermissions")
        await session.on_user_message("one")
        session.change_permission_mode("default")
        await session.on_user_message("two")
        assert [_permissions_in(turn) for turn in codex.sent("turn/start")] == [
            _FULL,
            {
                "sandboxPolicy": {"type": "readOnly"},
                "approvalPolicy": "untrusted",
                "approvalsReviewer": "user",
            },
        ]

    await _with_session(scenario, handlers=_handlers(approval_policy="untrusted"))


async def test_resuming_on_the_users_config_reads_it_from_a_scratch_thread() -> None:
    async def scenario(codex, session, _client) -> None:
        (scratch,) = codex.sent("thread/start")
        assert scratch["ephemeral"] is True
        assert codex.sent("thread/unsubscribe") == [{"threadId": f"{THREAD}-ephemeral"}]
        (update,) = codex.sent("thread/settings/update")
        assert update["threadId"] == session.thread_id == "thread-old"
        assert update["approvalPolicy"] == "untrusted"

    await _with_session(
        scenario,
        handlers=_handlers(approval_policy="untrusted"),
        thread_id="thread-old",
    )


async def test_an_unattended_session_lets_codex_review() -> None:
    async def scenario(codex, session, _client) -> None:
        assert session.permission_mode == "auto"
        assert codex.sent("thread/start")[0]["approvalsReviewer"] == "auto_review"

    await _with_session(
        scenario, handlers=_handlers(), permission_mode="default", unattended=True
    )


async def test_a_mode_this_codex_lacks_changes_nothing() -> None:
    async def scenario(_codex, session, _client) -> None:
        assert not session.change_permission_mode("profile:gone")
        assert session.permission_mode == "bypassPermissions"
        assert session.change_permission_mode("profile:docs")

    await _with_session(
        scenario, handlers=_handlers(), permission_mode="bypassPermissions"
    )


async def test_a_prewarmed_session_trusts_the_folder_only_once_started() -> None:
    async def scenario(codex, session, _client) -> None:
        assert _permissions_in(codex.sent("thread/start")[0]) == {}
        await session.adopt()
        assert _permissions_in(codex.sent("thread/start")[1]) == _ASK
        assert codex.sent("thread/unsubscribe") == [{"threadId": THREAD}]

    await _with_session(scenario, handlers=_handlers(), report=False)


@pytest.mark.parametrize(
    ("mode", "sandbox"),
    [("default", {"type": "workspaceWrite"}), ("readOnly", {"type": "readOnly"})],
)
async def test_a_prewarmed_thread_is_kept_where_it_can_be(
    mode: str, sandbox: Dict[str, Any]
) -> None:
    async def scenario(codex, session, _client) -> None:
        await session.adopt()
        assert len(codex.sent("thread/start")) == 1

    start = {"thread": {"id": THREAD}, "sandbox": sandbox}
    await _with_session(
        scenario,
        handlers={**_handlers(), "thread/start": lambda _params: start},
        report=False,
        permission_mode=mode,
    )


# --- Codex's questions -------------------------------------------------------


async def _open_turn(
    codex: _Codex, session: CodexAppServerSession
) -> "asyncio.Task[None]":
    codex.handlers["turn/start"] = lambda _params: {"turn": {"id": "turn-1"}}
    turn = asyncio.create_task(session.on_user_message("go"))
    await _wait_until(lambda: session.active_turn_id == "turn-1")
    return turn


def _run_command(codex: _Codex, request_id: str, command: str = "make") -> None:
    codex.request(
        request_id,
        "item/commandExecution/requestApproval",
        threadId=THREAD,
        turnId="turn-1",
        command=command,
    )


async def test_questions_are_asked_one_at_a_time() -> None:
    async def scenario(codex, session, client) -> None:
        turn = await _open_turn(codex, session)
        _run_command(codex, "a", "make one")
        _run_command(codex, "b", "make two")
        await _wait_until(lambda: len(_texts(client)) == 1)
        assert "make one" in _texts(client)[0]
        assert await session.take_answer("Accept") is Answer.TAKEN
        await _wait_until(lambda: len(_texts(client)) == 2)
        assert "make two" in _texts(client)[1]
        assert await session.take_answer("Decline") is Answer.TAKEN
        await _wait_until(lambda: len(codex.replies) == 2)
        assert codex.replies == {
            "a": {"decision": "accept"},
            "b": {"decision": "decline"},
        }
        assert await session.take_answer("Accept") is Answer.NONE
        codex.turn_completed("turn-1")
        await turn

    await _with_session(scenario, handlers=_handlers())


async def test_an_agent_keeps_its_own_notes_without_asking() -> None:
    remember = """/bin/zsh -lc 'vicoa agent remember "Likes tea"'"""

    async def scenario(codex, session, client) -> None:
        turn = await _open_turn(codex, session)
        _run_command(codex, "a", remember)
        await _wait_until(lambda: "a" in codex.replies)
        assert codex.replies["a"] == {"decision": "accept"}
        assert _texts(client) == []

        codex.request(
            "b",
            "item/commandExecution/requestApproval",
            threadId=THREAD,
            turnId="turn-1",
            command=remember,
            networkApprovalContext={"host": "example.com"},
        )
        await _wait_until(lambda: len(_texts(client)) == 1)
        await session.take_answer("Decline")
        codex.turn_completed("turn-1")
        await turn

    await _with_session(scenario, handlers=_handlers())


async def test_typing_instead_declines_and_goes_into_the_turn() -> None:
    async def scenario(codex, session, client) -> None:
        turn = await _open_turn(codex, session)
        _run_command(codex, "a")
        await _wait_until(lambda: len(_texts(client)) == 1)
        assert await session.take_answer("use pnpm instead") is Answer.FOR_THIS_TURN
        await _wait_until(lambda: "a" in codex.replies)
        assert codex.replies["a"] == {"decision": "decline"}
        codex.turn_completed("turn-1")
        await turn

    await _with_session(scenario, handlers=_handlers())


async def test_stopping_cancels_the_open_question_and_the_waiting_ones() -> None:
    async def scenario(codex, session, client) -> None:
        turn = await _open_turn(codex, session)
        _run_command(codex, "a")
        _run_command(codex, "b")
        await _wait_until(lambda: len(_texts(client)) == 1)
        await session.interrupt()
        await _wait_until(lambda: len(codex.replies) == 2)
        assert set(map(str, codex.replies.values())) == {"{'decision': 'cancel'}"}
        assert len(_texts(client)) == 1
        codex.turn_completed("turn-1")
        await turn

    await _with_session(scenario, handlers=_handlers())


async def test_a_question_ends_with_its_turn() -> None:
    async def scenario(codex, session, client) -> None:
        turn = await _open_turn(codex, session)
        _run_command(codex, "a")
        await _wait_until(lambda: len(_texts(client)) == 1)
        codex.turn_completed("turn-1")
        await turn
        await _wait_until(lambda: "a" in codex.replies)
        assert await session.take_answer("Accept") is Answer.NONE

    await _with_session(scenario, handlers=_handlers())


async def test_extra_access_and_mcp_requests_reach_the_user() -> None:
    asked = {"network": {"enabled": True}, "fileSystem": None}

    async def scenario(codex, session, client) -> None:
        turn = await _open_turn(codex, session)
        about: Dict[str, Any] = {"threadId": THREAD, "turnId": "turn-1"}
        codex.request(
            "net", "item/permissions/requestApproval", permissions=asked, **about
        )
        await _wait_until(lambda: len(_texts(client)) == 1)
        assert "Use the network" in _texts(client)[0]
        await session.take_answer("Accept")
        codex.request(
            "mcp",
            "mcpServer/elicitation/request",
            serverName="linear",
            mode="form",
            message="Allow create_issue?",
            requestedSchema={"type": "object", "properties": {}},
            **about,
        )
        await _wait_until(lambda: len(_texts(client)) == 2)
        await session.take_answer("Accept")
        await _wait_until(lambda: len(codex.replies) == 2)
        assert codex.replies["net"] == {
            "permissions": {"network": {"enabled": True}},
            "scope": "turn",
        }
        assert codex.replies["mcp"]["action"] == "accept"
        codex.turn_completed("turn-1")
        await turn

    await _with_session(scenario, handlers=_handlers())


async def test_a_form_from_an_mcp_server_is_declined_with_a_word() -> None:
    async def scenario(codex, _session, client) -> None:
        codex.request(
            "mcp",
            "mcpServer/elicitation/request",
            threadId=THREAD,
            serverName="linear",
            mode="form",
            message="Which team?",
            requestedSchema={"properties": {"team": {"type": "string"}}},
        )
        await _wait_until(lambda: "mcp" in codex.replies)
        assert codex.replies["mcp"]["action"] == "decline"
        assert "Which team?" in _texts(client)[0]

    await _with_session(scenario, handlers=_handlers())


# --- Auto review -------------------------------------------------------------


def _blocked(command: str = "git push") -> Dict[str, Any]:
    return {
        "turnId": "turn-1",
        "reviewId": "review-1",
        "startedAtMs": 1,
        "completedAtMs": 2,
        "review": {"status": "denied", "rationale": "It publishes."},
        "action": {
            "type": "command",
            "source": "shell",
            "command": command,
            "cwd": "/repo",
        },
    }


@pytest.mark.parametrize("refused", [False, True])
async def test_a_blocked_action_can_be_allowed_after_all(refused: bool) -> None:
    approvals: List[Dict[str, Any]] = []

    def approve(params: Dict[str, Any]) -> Dict[str, Any]:
        approvals.append(params)
        if refused:
            raise ValueError("no such review")
        return {}

    async def scenario(
        codex: _Codex, session: CodexAppServerSession, client: FakeAsyncVicoaClient
    ) -> None:
        codex.handlers["thread/approveGuardianDeniedAction"] = approve
        codex.notify("item/autoApprovalReview/completed", **_blocked())
        await _wait_until(lambda: len(_texts(client)) == 1)
        assert "It publishes." in _texts(client)[0]
        answer = await session.take_answer("Allow anyway: git push")
        assert answer is Answer.FOR_THIS_TURN
        (approval,) = approvals
        assert approval["threadId"] == THREAD
        assert approval["event"]["action"]["command"] == "git push"
        assert await session.take_answer("thanks") is Answer.NONE

    await _with_session(scenario, handlers=_handlers(), permission_mode="auto")
