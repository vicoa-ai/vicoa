"""Integration tests: a session archiving itself at the end of its turn
(protocol/self_archive.py). Hits a real database, so marked ``integration``.
"""

from collections.abc import Iterator
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.db.queries import create_user_message_with_access
from servers.api import routers
from servers.api.models import RequestUserInputRequest
from servers.api.routers import (
    archive_after_turn_endpoint,
    request_user_input_endpoint,
    update_agent_instance_status_endpoint,
)
from servers.shared.db.queries import create_user_message
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, AgentType, Message, User
from shared.database.session import SessionLocal

pytestmark = pytest.mark.integration

_TURN_END = {"status": "AWAITING_INPUT", "turn_end": True}


@pytest.fixture
def user_instance() -> Iterator[tuple[UUID, UUID]]:
    user_id, agent_id, instance_id = uuid4(), uuid4(), uuid4()
    with SessionLocal() as db:
        db.add(User(id=user_id, email=f"{user_id}@test.vicoa", display_name="t"))
        db.flush()
        db.add(AgentType(id=agent_id, user_id=user_id, name=f"agent-{agent_id}"))
        db.add(
            AgentInstance(
                id=instance_id,
                agent_type_id=agent_id,
                user_id=user_id,
                status=AgentStatus.ACTIVE,
                instance_metadata={"usage": {"context": 1}},
            )
        )
        db.commit()
    try:
        yield user_id, instance_id
    finally:
        with SessionLocal() as db:
            db.query(Message).filter(Message.agent_instance_id == instance_id).delete(
                synchronize_session=False
            )
            db.query(AgentInstance).filter(AgentInstance.user_id == user_id).delete()
            db.query(AgentType).filter(AgentType.user_id == user_id).delete()
            db.query(User).filter(User.id == user_id).delete()
            db.commit()


@pytest.fixture
def notifications(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    sent = AsyncMock()
    monkeypatch.setattr(routers, "send_message_notifications", sent)
    return sent


def _request_archive(user_id: UUID, instance_id: UUID) -> dict:
    with SessionLocal() as db:
        return archive_after_turn_endpoint(
            instance_id=instance_id, user_id=str(user_id), db=db
        )


def _row(instance_id: UUID) -> AgentInstance:
    with SessionLocal() as db:
        row = db.get(AgentInstance, instance_id)
        assert row is not None
        db.expunge(row)
        return row


def _end_turn(user_id: UUID, instance_id: UUID) -> dict:
    with SessionLocal() as db:
        return update_agent_instance_status_endpoint(
            instance_id=instance_id,
            status_data=dict(_TURN_END),
            user_id=str(user_id),
            db=db,
        )


def _agent_reply(instance_id: UUID) -> UUID:
    message_id = uuid4()
    with SessionLocal() as db:
        db.add(
            Message(
                id=message_id,
                agent_instance_id=instance_id,
                sender_type=SenderType.AGENT,
                content="All done.",
            )
        )
        db.commit()
    return message_id


async def _end_turn_on_reply(user_id: UUID, message_id: UUID) -> dict:
    with SessionLocal() as db:
        return await request_user_input_endpoint(
            message_id=message_id,
            user_id=str(user_id),
            db=db,
            request=RequestUserInputRequest(turn_end=True),
        )


def _reply_asks_for_input(message_id: UUID) -> bool:
    with SessionLocal() as db:
        message = db.get(Message, message_id)
        assert message is not None
        return message.requires_user_input


def test_requested_archive_happens_at_the_end_of_the_turn(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance
    assert _request_archive(user_id, instance_id)["status"] == "ACTIVE"
    assert _row(instance_id).instance_metadata == {
        "usage": {"context": 1},
        "archive_after_turn": True,
    }

    reply = _end_turn(user_id, instance_id)

    assert reply["status"] == "COMPLETED"
    row = _row(instance_id)
    assert row.status == AgentStatus.COMPLETED
    assert row.ended_at is not None
    assert row.instance_metadata == {"usage": {"context": 1}, "self_archived": True}


def test_end_of_turn_without_a_request_awaits_input(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance

    assert _end_turn(user_id, instance_id)["status"] == "AWAITING_INPUT"
    assert _row(instance_id).status == AgentStatus.AWAITING_INPUT


def test_end_of_turn_leaves_an_archived_session_archived(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance
    with SessionLocal() as db:
        update_agent_instance_status_endpoint(
            instance_id=instance_id,
            status_data={"status": "COMPLETED"},
            user_id=str(user_id),
            db=db,
        )

    assert _end_turn(user_id, instance_id)["status"] == "COMPLETED"
    assert _row(instance_id).status == AgentStatus.COMPLETED


def test_a_request_leaves_an_archived_session_as_it_is(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance
    with SessionLocal() as db:
        update_agent_instance_status_endpoint(
            instance_id=instance_id,
            status_data={"status": "COMPLETED"},
            user_id=str(user_id),
            db=db,
        )

    assert _request_archive(user_id, instance_id)["status"] == "COMPLETED"
    assert _row(instance_id).instance_metadata == {"usage": {"context": 1}}


async def test_requested_archive_happens_on_the_turns_last_reply(
    user_instance: tuple[UUID, UUID], notifications: AsyncMock
) -> None:
    user_id, instance_id = user_instance
    message_id = _agent_reply(instance_id)
    _request_archive(user_id, instance_id)

    reply = await _end_turn_on_reply(user_id, message_id)

    assert reply["messages"] == []
    assert _row(instance_id).status == AgentStatus.COMPLETED
    assert _reply_asks_for_input(message_id) is False
    notifications.assert_not_awaited()


async def test_last_reply_without_a_request_asks_for_input(
    user_instance: tuple[UUID, UUID], notifications: AsyncMock
) -> None:
    user_id, instance_id = user_instance
    message_id = _agent_reply(instance_id)

    await _end_turn_on_reply(user_id, message_id)

    assert _row(instance_id).status == AgentStatus.AWAITING_INPUT
    assert _reply_asks_for_input(message_id) is True
    notifications.assert_awaited_once()


def test_a_message_from_the_agent_facing_api_withdraws_the_request(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance
    _request_archive(user_id, instance_id)
    with SessionLocal() as db:
        create_user_message(db, str(instance_id), "one more thing", str(user_id))
        db.commit()

    assert _end_turn(user_id, instance_id)["status"] == "AWAITING_INPUT"
    assert _row(instance_id).instance_metadata == {"usage": {"context": 1}}


def test_a_message_from_the_app_withdraws_the_request(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance
    _request_archive(user_id, instance_id)
    with SessionLocal() as db:
        create_user_message_with_access(db, instance_id, user_id, "wait")
        db.commit()

    assert _end_turn(user_id, instance_id)["status"] == "AWAITING_INPUT"
    assert _row(instance_id).status == AgentStatus.AWAITING_INPUT


def test_turn_end_only_goes_with_awaiting_input(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance
    with SessionLocal() as db, pytest.raises(HTTPException) as exc:
        update_agent_instance_status_endpoint(
            instance_id=instance_id,
            status_data={"status": "COMPLETED", "turn_end": True},
            user_id=str(user_id),
            db=db,
        )
    assert exc.value.status_code == 400


def test_another_users_session_is_not_found(
    user_instance: tuple[UUID, UUID],
) -> None:
    _, instance_id = user_instance
    with pytest.raises(HTTPException) as exc:
        _end_turn(uuid4(), instance_id)
    assert exc.value.status_code == 404
    with pytest.raises(HTTPException) as exc:
        _request_archive(uuid4(), instance_id)
    assert exc.value.status_code == 404
