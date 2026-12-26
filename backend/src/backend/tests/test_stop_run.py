"""Stop run: `POST /agent-instances/{id}/stop-run`."""

from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest

from backend.api import agents
from backend.db import queries
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, Message, User
from shared.database.task_models import Task

EARLIER = datetime.now(timezone.utc) - timedelta(hours=1)


@pytest.fixture
def add_session(test_db, test_user, test_agent_type):
    def _add(
        starter: AgentInstance | None = None,
        *,
        status: AgentStatus = AgentStatus.ACTIVE,
        user_id: UUID | None = None,
    ) -> AgentInstance:
        session = AgentInstance(
            id=uuid4(),
            agent_type_id=test_agent_type.id,
            user_id=user_id or test_user.id,
            status=status,
            started_at=starter.started_at + timedelta(minutes=1)
            if starter
            else EARLIER,
            instance_metadata={"started_by_session_id": str(starter.id)}
            if starter
            else None,
        )
        test_db.add(session)
        test_db.commit()
        return session

    return _add


@pytest.fixture
def broadcasts(monkeypatch) -> list[tuple[str, str]]:
    """(update type, session it is about), in the order they went out."""
    sent: list[tuple[str, str]] = []

    def _record(user_id: str, payload: dict, rooms: list[str]) -> None:
        (session_id,) = [
            room.rsplit(":", 1)[1]
            for room in rooms
            if room.startswith(f"user:{user_id}:session:")
        ]
        sent.append((payload["body"]["t"], session_id))

    monkeypatch.setattr(agents, "post_broadcast", _record)
    return sent


def _stop(client, session: AgentInstance) -> list[str]:
    response = client.post(f"/api/v1/agent-instances/{session.id}/stop-run")
    assert response.status_code == 200, response.text
    return [archived["id"] for archived in response.json()["archived"]]


def _messages(db, session: AgentInstance) -> list[Message]:
    return (
        db.query(Message)
        .filter(Message.agent_instance_id == session.id)
        .order_by(Message.created_at)
        .all()
    )


def test_it_interrupts_the_starter_and_archives_the_chain(
    authenticated_client, test_db, add_session, broadcasts
):
    starter = add_session()
    child = add_session(starter)
    grandchild = add_session(child, status=AgentStatus.STARTING)
    reviewed = add_session(starter, status=AgentStatus.REVIEWED)
    failed = add_session(starter, status=AgentStatus.FAILED)
    beside = add_session()

    archived = _stop(authenticated_client, starter)

    assert set(archived) == {str(s.id) for s in (child, grandchild, reviewed)}
    for session in (child, grandchild, reviewed):
        test_db.refresh(session)
        assert session.status == AgentStatus.COMPLETED
        assert session.ended_at is not None
    for session, status in (
        (starter, AgentStatus.ACTIVE),
        (beside, AgentStatus.ACTIVE),
        (failed, AgentStatus.FAILED),
    ):
        test_db.refresh(session)
        assert session.status == status

    (interrupt,) = _messages(test_db, starter)
    assert '"setting": "interrupt"' in interrupt.content
    assert not any(_messages(test_db, s) for s in (child, grandchild, reviewed))
    # Told to stop before anything it started is.
    assert broadcasts[0] == ("new-message", str(starter.id))
    assert {id_ for kind, id_ in broadcasts[1:]} == set(archived)


def test_an_idle_starter_is_left_alone(authenticated_client, test_db, add_session):
    starter = add_session(status=AgentStatus.AWAITING_INPUT)
    child = add_session(starter)

    assert _stop(authenticated_client, starter) == [str(child.id)]
    test_db.refresh(starter)
    assert starter.status == AgentStatus.AWAITING_INPUT
    assert _messages(test_db, starter) == []


def test_what_they_already_sent_the_starter_does_not_wake_it(
    authenticated_client, test_db, add_session, broadcasts
):
    starter = add_session()
    child = add_session(starter)

    def _queue(content: str, **metadata: str) -> Message:
        message = Message(
            agent_instance_id=starter.id,
            sender_type=SenderType.USER,
            content=content,
            message_metadata={"queue": {"status": "queued"}, **metadata},
        )
        test_db.add(message)
        test_db.commit()
        return message

    report = _queue("Done.", from_session_id=str(child.id))
    typed = _queue("Look at the tests too.")

    _stop(authenticated_client, starter)

    for message, status in ((report, "cancelled"), (typed, "queued")):
        test_db.refresh(message)
        metadata = message.message_metadata or {}
        assert metadata["queue"]["status"] == status
    assert broadcasts[0] == ("message-update", str(starter.id))


def test_one_started_meanwhile_is_archived_too(
    authenticated_client, test_db, add_session, monkeypatch
):
    starter = add_session()
    child = add_session(starter)
    late: list[AgentInstance] = []
    notify = queries._notify_terminate

    def _start_another(db, instance_id: UUID) -> None:
        notify(db, instance_id)
        if not late:
            late.append(add_session(starter))

    monkeypatch.setattr(queries, "_notify_terminate", _start_another)

    archived = _stop(authenticated_client, starter)

    assert archived == [str(child.id), str(late[0].id)]


def test_the_linked_tasks_are_reported_and_left_alone(
    authenticated_client, test_db, test_user, add_session
):
    task = Task(user_id=test_user.id, title="Write the tests")
    test_db.add(task)
    test_db.flush()
    starter = add_session()
    child = add_session(starter)
    child.task_id = task.id
    test_db.commit()
    status = task.status

    response = authenticated_client.post(
        f"/api/v1/agent-instances/{starter.id}/stop-run"
    )

    assert response.json() == {
        "archived": [{"id": str(child.id), "task_id": str(task.id)}]
    }
    test_db.refresh(task)
    assert task.status == status


def test_marking_a_quiet_session_unread_puts_it_before_the_user(
    authenticated_client, test_db, add_session
):
    child = add_session(add_session(), status=AgentStatus.REVIEWED)
    child.instance_metadata = {**child.instance_metadata, "quiet_turn_end": True}
    test_db.commit()

    response = authenticated_client.put(
        f"/api/v1/agent-instances/{child.id}/status",
        json={"status": "AWAITING_INPUT"},
    )

    assert response.status_code == 200
    test_db.refresh(child)
    assert "quiet_turn_end" not in child.instance_metadata


def test_a_run_of_someone_else_is_not_found(authenticated_client, test_db, add_session):
    stranger = User(id=uuid4(), email="stranger@example.com")
    test_db.add(stranger)
    test_db.commit()
    starter = add_session(user_id=stranger.id)
    child = add_session(starter, user_id=stranger.id)

    response = authenticated_client.post(
        f"/api/v1/agent-instances/{starter.id}/stop-run"
    )

    assert response.status_code == 404
    test_db.refresh(child)
    assert child.status == AgentStatus.ACTIVE
