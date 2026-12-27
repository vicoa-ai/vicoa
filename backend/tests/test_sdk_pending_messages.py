"""SDK reads of ``GET /api/v1/messages/pending``, sync and async.

Rows are built from the server's own ``MessageResponse``, so a key the server
adds gets parsed here too.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from servers.api.models import GetMessagesResponse, MessageResponse
from vicoa.sdk.async_client import AsyncVicoaClient
from vicoa.sdk.client import VicoaClient


INSTANCE_ID = "00000000-0000-0000-0000-0000000000a1"
AGENT_MESSAGE_ID = "00000000-0000-0000-0000-0000000000b1"
REPLY_ID = "00000000-0000-0000-0000-0000000000c1"
ATTACHMENT_METADATA = {
    "attachments": [
        {"id": "att-1", "type": "image", "mime_type": "image/png", "name": "a.png"}
    ]
}


def _pending_body(
    content: str = "Allow once",
    message_metadata: dict[str, Any] | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    response = GetMessagesResponse(
        agent_instance_id=INSTANCE_ID,
        messages=[
            MessageResponse(
                id=REPLY_ID,
                content=content,
                sender_type="USER",
                created_at="2026-12-15T02:00:00+00:00",
                requires_user_input=False,
                message_metadata=message_metadata,
            )
        ],
        status="ok",
    )
    body = json.loads(response.model_dump_json())
    for row in body["messages"]:
        row.update(extra or {})
    return body


def _route(method: str, path: str, pending: dict[str, Any]) -> dict[str, Any]:
    if method == "POST" and path == "/api/v1/messages/agent":
        return {
            "success": True,
            "agent_instance_id": INSTANCE_ID,
            "message_id": AGENT_MESSAGE_ID,
            "queued_user_messages": [],
        }
    if (
        method == "PATCH"
        and path == f"/api/v1/messages/{AGENT_MESSAGE_ID}/request-input"
    ):
        return {"agent_instance_id": INSTANCE_ID, "messages": []}
    if method == "GET" and path == "/api/v1/messages/pending":
        return pending
    raise AssertionError(f"unexpected request {method} {path}")


def _sync_client(
    monkeypatch: pytest.MonkeyPatch, pending: dict[str, Any]
) -> VicoaClient:
    client = VicoaClient(api_key="t", base_url="http://example.invalid")

    def fake_request(method: str, path: str, **_: Any) -> dict[str, Any]:
        return _route(method, path, pending)

    monkeypatch.setattr(client, "_make_request", fake_request)
    return client


def _async_client(
    monkeypatch: pytest.MonkeyPatch, pending: dict[str, Any]
) -> AsyncVicoaClient:
    client = AsyncVicoaClient(api_key="t", base_url="http://example.invalid")

    async def fake_request(method: str, path: str, **_: Any) -> dict[str, Any]:
        return _route(method, path, pending)

    monkeypatch.setattr(client, "_make_request", fake_request)
    return client


ROWS = [
    pytest.param({}, None, id="metadata-null"),
    pytest.param(
        {"message_metadata": ATTACHMENT_METADATA}, ATTACHMENT_METADATA, id="attachment"
    ),
    pytest.param(
        {"extra": {"sender_user_id": "u-1", "a_later_field": [1, 2]}},
        None,
        id="unknown-keys",
    ),
]


@pytest.mark.parametrize(("body_kwargs", "expected_metadata"), ROWS)
def test_sync_pending_messages_parse(
    monkeypatch: pytest.MonkeyPatch,
    body_kwargs: dict[str, Any],
    expected_metadata: dict[str, Any] | None,
) -> None:
    client = _sync_client(monkeypatch, _pending_body(**body_kwargs))

    result = client.get_pending_messages(INSTANCE_ID, AGENT_MESSAGE_ID)

    assert result.status == "ok"
    assert [(m.id, m.content) for m in result.messages] == [(REPLY_ID, "Allow once")]
    assert result.messages[0].message_metadata == expected_metadata


@pytest.mark.parametrize(("body_kwargs", "expected_metadata"), ROWS)
async def test_async_pending_messages_parse(
    monkeypatch: pytest.MonkeyPatch,
    body_kwargs: dict[str, Any],
    expected_metadata: dict[str, Any] | None,
) -> None:
    client = _async_client(monkeypatch, _pending_body(**body_kwargs))

    result = await client.get_pending_messages(INSTANCE_ID, AGENT_MESSAGE_ID)

    assert result.status == "ok"
    assert [(m.id, m.content) for m in result.messages] == [(REPLY_ID, "Allow once")]
    assert result.messages[0].message_metadata == expected_metadata


def test_sync_send_message_waiting_for_input_returns_the_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _sync_client(monkeypatch, _pending_body())

    response = client.send_message(
        content="Allow edit?",
        agent_instance_id=INSTANCE_ID,
        requires_user_input=True,
        poll_interval=0,
        timeout_minutes=1,
    )

    assert response.queued_user_messages == ["Allow once"]


async def test_async_send_message_waiting_for_input_returns_the_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _async_client(monkeypatch, _pending_body())

    response = await client.send_message(
        content="Waiting for your input...",
        agent_instance_id=INSTANCE_ID,
        requires_user_input=True,
        poll_interval=0,
        timeout_minutes=1,
    )

    assert response.queued_user_messages == ["Allow once"]


def test_sync_request_user_input_returns_the_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _sync_client(monkeypatch, _pending_body("go on"))

    replies = client.request_user_input(
        AGENT_MESSAGE_ID, timeout_minutes=1, poll_interval=0
    )

    assert replies == ["go on"]


async def test_async_request_user_input_returns_the_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _async_client(monkeypatch, _pending_body("go on"))

    replies = await client.request_user_input(
        AGENT_MESSAGE_ID, timeout_minutes=1, poll_interval=0
    )

    assert replies == ["go on"]


def test_sync_send_message_waits_past_what_is_not_a_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The next read continues from the skipped message: the server moved its
    cursor there, and answers any older one with "stale"."""
    client = VicoaClient(api_key="t", base_url="http://example.invalid")
    pending = [_pending_body("a report"), _pending_body("Allow once")]
    read_from: list[str] = []

    def fake_request(method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        if path == "/api/v1/messages/pending":
            read_from.append(kwargs["params"]["last_read_message_id"])
            return pending.pop(0)
        return _route(method, path, {})

    monkeypatch.setattr(client, "_make_request", fake_request)

    response = client.send_message(
        content="Allow?",
        agent_instance_id=INSTANCE_ID,
        requires_user_input=True,
        poll_interval=0,
        is_reply=lambda text: text != "a report",
    )

    assert response.queued_user_messages == ["Allow once"]
    assert read_from == [AGENT_MESSAGE_ID, REPLY_ID]
