"""Integration tests: a session archiving itself at the end of its turn
(protocol/self_archive.py). Hits a real database, so marked ``integration``.
"""

from collections.abc import Iterator
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from backend.db.queries import create_user_message_with_access
from servers.api.models import UpdateAgentInstanceRequest
from servers.api.routers import (
    update_agent_instance_endpoint,
    update_agent_instance_status_endpoint,
)
from servers.shared.db.queries import create_user_message
from shared.database.enums import AgentStatus
from shared.database.models import AgentInstance, AgentType, Message, User
from shared.database.session import SessionLocal

pytestmark = pytest.mark.integration

_CONDITIONAL = {"status": "COMPLETED", "if_archive_requested": True}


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


def _request_archive(user_id: UUID, instance_id: UUID) -> None:
    """What the CLI sends for its own session."""
    with SessionLocal() as db:
        update_agent_instance_endpoint(
            instance_id=instance_id,
            update_data=UpdateAgentInstanceRequest(
                instance_metadata={"archive_after_turn": True}
            ),
            user_id=str(user_id),
            db=db,
        )


def _row(instance_id: UUID) -> tuple[AgentStatus, dict | None]:
    with SessionLocal() as db:
        row = db.get(AgentInstance, instance_id)
        assert row is not None
        return row.status, row.instance_metadata


def _end_turn(user_id: UUID, instance_id: UUID) -> dict:
    with SessionLocal() as db:
        return update_agent_instance_status_endpoint(
            instance_id=instance_id,
            status_data=dict(_CONDITIONAL),
            user_id=str(user_id),
            db=db,
        )


def test_requested_archive_happens_at_the_end_of_the_turn(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance
    _request_archive(user_id, instance_id)
    assert _row(instance_id)[1] == {
        "usage": {"context": 1},
        "archive_after_turn": True,
    }

    reply = _end_turn(user_id, instance_id)

    assert reply["status"] == "COMPLETED"
    status, metadata = _row(instance_id)
    assert status == AgentStatus.COMPLETED
    assert metadata == {"usage": {"context": 1}}


def test_end_of_turn_without_a_request_changes_nothing(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance

    reply = _end_turn(user_id, instance_id)

    assert reply["status"] == "ACTIVE"
    assert _row(instance_id)[0] == AgentStatus.ACTIVE


def test_a_message_from_the_agent_facing_api_withdraws_the_request(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance
    _request_archive(user_id, instance_id)
    with SessionLocal() as db:
        create_user_message(db, str(instance_id), "one more thing", str(user_id))
        db.commit()

    assert _end_turn(user_id, instance_id)["status"] == "ACTIVE"
    assert _row(instance_id)[1] == {"usage": {"context": 1}}


def test_a_message_from_the_app_withdraws_the_request(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance
    _request_archive(user_id, instance_id)
    with SessionLocal() as db:
        create_user_message_with_access(db, instance_id, user_id, "wait")
        db.commit()

    assert _end_turn(user_id, instance_id)["status"] == "ACTIVE"
    assert _row(instance_id)[0] == AgentStatus.ACTIVE


def test_the_condition_only_goes_with_completed(
    user_instance: tuple[UUID, UUID],
) -> None:
    user_id, instance_id = user_instance
    with SessionLocal() as db, pytest.raises(HTTPException) as exc:
        update_agent_instance_status_endpoint(
            instance_id=instance_id,
            status_data={"status": "AWAITING_INPUT", "if_archive_requested": True},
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
