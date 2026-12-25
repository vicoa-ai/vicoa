"""The items are the ones ``codex app-server`` 0.176 sends, in its two
multi-agent modes."""

import asyncio
import contextlib
import uuid
from typing import Any, Dict, List, Optional
from unittest.mock import Mock

import pytest
from _fakes import FakeAsyncVicoaClient

from integrations.headless.codex.transport import CodexTransport
from integrations.headless.codex_app_server import CodexAppServerSession

MAIN = "main-thread"
CHILD = "child-thread"


@pytest.fixture
def client() -> FakeAsyncVicoaClient:
    return FakeAsyncVicoaClient()


@pytest.fixture
def session(client) -> CodexAppServerSession:
    session = CodexAppServerSession(
        vicoa_client=client,
        instance_id="inst-1",
        cwd="/tmp",
        transport=CodexTransport(reader=Mock(), writer=Mock()),
    )
    session.thread_id = MAIN
    return session


async def _completed(
    session: CodexAppServerSession,
    item: Dict[str, Any],
    thread_id: Optional[str] = MAIN,
    turn_id: str = "turn-1",
) -> None:
    await session._handle_notification(
        "item/completed", {"threadId": thread_id, "turnId": turn_id, "item": item}
    )


def _message(item_id: str, text: str, phase: str = "commentary") -> Dict[str, Any]:
    return {"type": "agentMessage", "id": item_id, "text": text, "phase": phase}


def _groups(client: FakeAsyncVicoaClient) -> List[Optional[Dict[str, Any]]]:
    return [
        (sent["message_metadata"] or {}).get("subagent")
        for sent in client.sent_messages
    ]


async def test_a_sub_agents_output_is_grouped_and_the_main_threads_is_not(
    session, client
):
    await _completed(
        session,
        {
            "type": "collabAgentToolCall",
            "id": "call_1",
            "tool": "spawnAgent",
            "status": "completed",
            "prompt": "List the files\nin the repo",
            "model": "gpt-5",
            "receiverThreadIds": [CHILD],
        },
    )
    await _completed(session, _message("m1", "Looking."), CHILD, "child-turn")
    await _completed(
        session, _message("m2", "3 files.", "final_answer"), CHILD, "child-turn"
    )
    await _completed(session, _message("m3", "Done.", "final_answer"))

    step = {
        "tool_use_id": "child-turn",
        "subagent_type": "agent",
        "description": "List the files",
        "role": "step",
    }
    assert _groups(client) == [
        None,
        step,
        {**step, "role": "result", "status": "completed"},
        None,
    ]
    assert client.sent_messages[0]["content"] == (
        "🔧 Using tool: Agent - `List the files` (model: gpt-5)"
        "\n\nList the files\nin the repo"
    )


async def test_a_named_sub_agent_keeps_its_name(session, client):
    await _completed(
        session,
        {
            "type": "subAgentActivity",
            "id": "call_1",
            "kind": "started",
            "agentThreadId": CHILD,
            "agentPath": "/root/lister",
        },
    )
    await _completed(session, _message("m1", "Looking."), CHILD, "child-turn")

    [group] = _groups(client)
    assert group is not None
    assert (group["subagent_type"], group["description"]) == ("lister", "")


async def test_more_work_for_a_sub_agent_is_a_new_group(session, client):
    await _completed(session, _message("m1", "One."), CHILD, "child-turn-1")
    await _completed(session, _message("m2", "Two."), CHILD, "child-turn-2")

    assert [group and group["tool_use_id"] for group in _groups(client)] == [
        "child-turn-1",
        "child-turn-2",
    ]


async def test_a_sub_agents_reasoning_stays_a_thinking_card(session, client):
    await _completed(
        session, {"type": "reasoning", "id": "r1", "summary": ["Hm."]}, CHILD
    )

    assert set(client.sent_messages[0]["message_metadata"]) == {"thinking", "subagent"}


async def test_a_sub_agents_tokens_are_not_the_main_context(session):
    def usage(total: int) -> Dict[str, Any]:
        tokens = {"totalTokens": total, "inputTokens": total, "outputTokens": 0}
        return {"total": tokens, "last": tokens, "modelContextWindow": 1000}

    async def report(thread_id: str, total: int) -> None:
        await session._handle_notification(
            "thread/tokenUsage/updated",
            {"threadId": thread_id, "turnId": "t", "tokenUsage": usage(total)},
        )

    await report(MAIN, 500)
    main_usage = session._usage.core()
    await report(CHILD, 20)

    assert main_usage is not None
    assert session._usage.core() == main_usage


async def test_an_item_has_one_message_id(session, client):
    await _completed(session, _message("m1", "Hi."))
    await _completed(session, _message("m1", "Hi."))
    await _completed(session, _message("m1", "Something else."))
    await _completed(session, _message("m1", "Hi."), turn_id="turn-2")
    await _completed(session, _message("m1", "Hi."), CHILD)

    first, again, *others = [sent["message_id"] for sent in client.sent_messages]
    assert first == again == str(uuid.UUID(first))
    assert len({first, *others}) == 4


async def test_a_lost_response_is_retried_under_the_same_id(session):
    from aiohttp import web
    from vicoa.sdk.async_client import AsyncVicoaClient

    received: List[Dict[str, Any]] = []

    async def store(request: web.Request) -> web.StreamResponse:
        received.append(await request.json())
        if len(received) == 1 and request.transport is not None:
            request.transport.close()
        return web.json_response(
            {
                "success": True,
                "agent_instance_id": received[0]["agent_instance_id"],
                "message_id": received[0]["message_id"],
                "queued_user_messages": [],
            }
        )

    app = web.Application()
    app.router.add_post("/api/v1/messages/agent", store)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = runner.addresses[0][1]
    session.instance_id = str(uuid.uuid4())
    session.vicoa_client = AsyncVicoaClient(
        "key", f"http://127.0.0.1:{port}", backoff_factor=0.01
    )
    try:
        await session._post_agent_message("Hi.", message_id=str(uuid.uuid4()))
    finally:
        with contextlib.suppress(asyncio.CancelledError):
            await session.vicoa_client.close()
        await runner.cleanup()

    assert len(received) == 2
    assert received[0] == received[1]
