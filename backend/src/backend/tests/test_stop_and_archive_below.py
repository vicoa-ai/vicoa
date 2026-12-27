"""Stopping and archiving a session along with the ones it started."""

from uuid import UUID, uuid4

import pytest

from backend.api import agents
from backend.db import queries
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, Message, User
from shared.database.task_models import Task

INTERRUPT = '"setting": "interrupt"'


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


@pytest.fixture
def written(test_db):
    """What was written to a session, oldest first."""

    def _written(session: AgentInstance) -> list[Message]:
        return (
            test_db.query(Message)
            .filter(Message.agent_instance_id == session.id)
            .order_by(Message.created_at)
            .all()
        )

    return _written


def _stop_all(client, session: AgentInstance) -> None:
    response = client.post(f"/api/v1/agent-instances/{session.id}/stop-all")
    assert response.status_code == 200, response.text


def _set_status(client, session: AgentInstance, status: str) -> dict:
    response = client.put(
        f"/api/v1/agent-instances/{session.id}/status", json={"status": status}
    )
    assert response.status_code == 200, response.text
    return response.json()


def _status(db, session: AgentInstance) -> AgentStatus:
    db.refresh(session)
    return session.status


class TestStopAll:
    def test_it_interrupts_the_chain_and_archives_nothing(
        self, authenticated_client, test_db, add_session, broadcasts, written
    ):
        starter = add_session()
        child = add_session(starter)
        grandchild = add_session(child)
        beside = add_session()

        _stop_all(authenticated_client, starter)

        for session in (starter, child, grandchild):
            assert _status(test_db, session) == AgentStatus.ACTIVE
            (interrupt,) = written(session)
            assert INTERRUPT in interrupt.content
        assert written(beside) == []
        # The starter first, so that it can't hand the work out again.
        assert broadcasts[0] == ("new-message", str(starter.id))

    def test_only_a_turn_under_way_is_interrupted(
        self, authenticated_client, test_db, add_session, written
    ):
        starter = add_session(status=AgentStatus.AWAITING_INPUT)
        idle = add_session(starter, status=AgentStatus.REVIEWED)
        closed = add_session(starter, status=AgentStatus.COMPLETED)
        asking = add_session(starter, status=AgentStatus.AWAITING_INPUT)
        asking.instance_metadata = {
            **asking.instance_metadata,
            "open_prompt": str(uuid4()),
        }
        test_db.commit()

        _stop_all(authenticated_client, starter)

        assert INTERRUPT in written(asking)[0].content
        for session, status in (
            (starter, AgentStatus.AWAITING_INPUT),
            (idle, AgentStatus.REVIEWED),
            (closed, AgentStatus.COMPLETED),
        ):
            assert _status(test_db, session) == status
            assert written(session) == []

    def test_one_that_has_not_come_up_is_archived(
        self, authenticated_client, test_db, add_session, written
    ):
        starter = add_session()
        coming_up = add_session(starter, status=AgentStatus.STARTING)

        _stop_all(authenticated_client, starter)

        assert _status(test_db, coming_up) == AgentStatus.COMPLETED
        assert written(coming_up) == []

    def test_the_starter_is_owed_nothing_it_asked_for_before(
        self, authenticated_client, test_db, add_session, broadcasts
    ):
        starter = add_session()
        # One waiting on a session of its own is idle, and won't report now.
        waiting = add_session(starter, status=AgentStatus.AWAITING_INPUT)
        working = add_session(waiting)

        _stop_all(authenticated_client, starter)

        for session in (waiting, working):
            test_db.refresh(session)
            assert "stopped_with_starter_at" in session.instance_metadata
            assert ("instance-update", str(session.id)) in broadcasts
        test_db.refresh(starter)
        assert "stopped_with_starter_at" not in (starter.instance_metadata or {})

    def test_what_they_sent_each_other_does_not_start_another_turn(
        self, authenticated_client, test_db, add_session, broadcasts
    ):
        starter = add_session()
        child = add_session(starter)

        def _queue(to: AgentInstance, content: str, **metadata: str) -> Message:
            message = Message(
                agent_instance_id=to.id,
                sender_type=SenderType.USER,
                content=content,
                message_metadata={"queue": {"status": "queued"}, **metadata},
            )
            test_db.add(message)
            test_db.commit()
            return message

        report = _queue(starter, "Done.", from_session_id=str(child.id))
        more = _queue(child, "Then the docs.", from_session_id=str(starter.id))
        typed = _queue(starter, "Look at the tests too.")

        _stop_all(authenticated_client, starter)

        for message, status in (
            (report, "cancelled"),
            (more, "cancelled"),
            (typed, "queued"),
        ):
            test_db.refresh(message)
            metadata = message.message_metadata or {}
            assert metadata["queue"]["status"] == status
        assert ("message-update", str(starter.id)) in broadcasts
        assert ("message-update", str(child.id)) in broadcasts

    def test_someone_elses_is_not_found(
        self, authenticated_client, test_db, add_session, written
    ):
        stranger = User(id=uuid4(), email="stranger@example.com")
        test_db.add(stranger)
        test_db.commit()
        starter = add_session(user_id=stranger.id)
        child = add_session(starter, user_id=stranger.id)

        response = authenticated_client.post(
            f"/api/v1/agent-instances/{starter.id}/stop-all"
        )

        assert response.status_code == 404
        assert written(child) == []


class TestArchive:
    def test_it_takes_the_open_sessions_below_along(
        self, authenticated_client, test_db, add_session, broadcasts, written
    ):
        starter = add_session()
        child = add_session(starter)
        grandchild = add_session(child, status=AgentStatus.STARTING)
        reviewed = add_session(starter, status=AgentStatus.REVIEWED)
        failed = add_session(starter, status=AgentStatus.FAILED)
        beside = add_session()

        archived = _set_status(authenticated_client, starter, "COMPLETED")

        below = (child, grandchild, reviewed)
        assert archived["status"] == "COMPLETED"
        assert {s["id"] for s in archived["archived_below"]} == {
            str(s.id) for s in below
        }
        for session in (starter, *below):
            assert _status(test_db, session) == AgentStatus.COMPLETED
            assert session.ended_at is not None
            assert ("instance-update", str(session.id)) in broadcasts
            assert written(session) == []
        assert _status(test_db, failed) == AgentStatus.FAILED
        assert _status(test_db, beside) == AgentStatus.ACTIVE

    def test_what_started_it_stays_open(
        self, authenticated_client, test_db, add_session
    ):
        starter = add_session()
        child = add_session(starter)

        archived = _set_status(authenticated_client, child, "COMPLETED")

        assert archived["archived_below"] == []
        assert _status(test_db, starter) == AgentStatus.ACTIVE

    @pytest.mark.parametrize("status", ["REVIEWED", "AWAITING_INPUT"])
    def test_no_other_status_reaches_them(
        self, authenticated_client, test_db, add_session, status
    ):
        starter = add_session()
        child = add_session(starter)

        _set_status(authenticated_client, starter, status)

        assert _status(test_db, child) == AgentStatus.ACTIVE

    def test_one_started_meanwhile_is_archived_too(
        self, authenticated_client, add_session, monkeypatch
    ):
        starter = add_session()
        child = add_session(starter)
        late: list[AgentInstance] = []
        notify = queries._notify_terminate

        def _start_another(db, instance_id: UUID) -> None:
            notify(db, instance_id)
            if instance_id == child.id and not late:
                late.append(add_session(starter))

        monkeypatch.setattr(queries, "_notify_terminate", _start_another)

        archived = _set_status(authenticated_client, starter, "COMPLETED")

        assert [s["id"] for s in archived["archived_below"]] == [
            str(child.id),
            str(late[0].id),
        ]

    def test_the_linked_tasks_are_reported_and_left_alone(
        self, authenticated_client, test_db, test_user, add_session
    ):
        task = Task(user_id=test_user.id, title="Write the tests")
        test_db.add(task)
        test_db.flush()
        starter = add_session()
        child = add_session(starter)
        child.task_id = task.id
        test_db.commit()
        status = task.status

        archived = _set_status(authenticated_client, starter, "COMPLETED")

        assert archived["archived_below"] == [
            {"id": str(child.id), "task_id": str(task.id)}
        ]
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
