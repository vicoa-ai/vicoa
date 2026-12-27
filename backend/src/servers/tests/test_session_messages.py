"""Messages one session sends to another: stored first, then read by someone."""

from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import servers.session_messages as session_messages
from protocol.session_messages import format_session_message
from protocol.started_sessions import OPEN_PROMPT, STARTED_BY_SESSION_ID
from servers.api.auth import get_current_user_id
from servers.api.routers import agent_router
from servers.api.session_messages import session_message_router
from servers.scheduler import session_dispatch
from servers.shared.db.queries import create_agent_message, wait_for_answer
from shared.database.agent_instances import request_archive_after_turn
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, AgentType, Machine, Message, User
from shared.database.session import get_db
from shared.websocket.rpc import RpcError

# Delivery opens and commits its own sessions.
pytestmark = pytest.mark.committed_db


class FakeSockets:
    def __init__(self) -> None:
        self.connected: set[str] = set()
        self.broadcasts: list[tuple[str, dict, list[str]]] = []

    def is_session_connected(self, instance_id: str) -> bool:
        return instance_id in self.connected

    def broadcast_update(self, user_id: str, payload: dict, rooms: list[str]) -> None:
        self.broadcasts.append((user_id, payload, rooms))


class FakeRpc:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, str, dict]] = []
        self.result: Any = {}
        self.error: RpcError | None = None

    async def call(self, user_id: str, machine_id: str, method: str, params: dict):
        self.calls.append((user_id, machine_id, method, params))
        if self.error is not None:
            raise self.error
        return self.result


@pytest.fixture
def user(test_db) -> User:
    return test_db.query(User).first()


@pytest.fixture
def sockets(monkeypatch, db_session_factory) -> FakeSockets:
    fake = FakeSockets()
    for module in (session_messages, session_dispatch):
        monkeypatch.setattr(module, "SessionLocal", db_session_factory)
        monkeypatch.setattr(module, "connection_manager", fake)
    return fake


@pytest.fixture
def rpc(monkeypatch) -> FakeRpc:
    fake = FakeRpc()
    monkeypatch.setattr(session_dispatch.rpc_router, "call", fake.call)
    return fake


@pytest.fixture
def client(test_db, user, sockets, rpc) -> TestClient:
    app = FastAPI()
    app.include_router(session_message_router, prefix="/api/v1")
    app.include_router(agent_router, prefix="/api/v1")
    app.dependency_overrides[get_db] = lambda: test_db
    app.dependency_overrides[get_current_user_id] = lambda: str(user.id)
    return TestClient(app)


def _session(
    test_db,
    owner: User,
    status: AgentStatus = AgentStatus.AWAITING_INPUT,
    name: str | None = None,
    machine: Machine | None = None,
) -> AgentInstance:
    row = AgentInstance(
        id=uuid4(),
        agent_type_id=test_db.query(AgentType).first().id,
        user_id=owner.id,
        status=status,
        name=name,
        started_at=datetime.now(timezone.utc),
        machine_id=machine.id if machine else None,
        project="~/repo" if machine else None,
        home_dir="/home/me" if machine else None,
        session_config={"agent": "codex"},
    )
    test_db.add(row)
    test_db.commit()
    return row


@pytest.fixture
def starter(test_db, user) -> AgentInstance:
    return _session(test_db, user, AgentStatus.ACTIVE, name="Ship  the\nplan")


@pytest.fixture
def machine(test_db, user) -> Machine:
    row = Machine(id=uuid4(), user_id=user.id, display_name="desk")
    test_db.add(row)
    test_db.commit()
    return row


@pytest.fixture
def worker(test_db, user, machine) -> AgentInstance:
    return _session(test_db, user, name="Review", machine=machine)


def _send(client: TestClient, target: AgentInstance, sender: AgentInstance, **body):
    return client.post(
        f"/api/v1/agent-instances/{target.id}/session-messages",
        json={"from_session_id": str(sender.id), "content": "Look at it", **body},
    )


def _messages(test_db, instance: AgentInstance) -> list[Message]:
    test_db.expire_all()
    return (
        test_db.query(Message)
        .filter(Message.agent_instance_id == instance.id)
        .order_by(Message.created_at)
        .all()
    )


def _metadata(message: Message) -> dict:
    assert message.message_metadata is not None
    return message.message_metadata


def _status(test_db, instance: AgentInstance) -> AgentStatus:
    test_db.expire_all()
    return test_db.get(AgentInstance, instance.id).status


def _ask(test_db, instance: AgentInstance, content: str = "Run it?") -> UUID:
    message = create_agent_message(
        test_db, instance.id, content, requires_user_input=True
    )
    test_db.commit()
    return message.id


class TestDelivery:
    def test_idle_connected_session_starts_on_it(
        self, client, test_db, user, starter, worker, sockets, rpc
    ):
        sockets.connected.add(str(worker.id))

        response = _send(client, worker, starter)

        assert response.status_code == 200
        assert response.json()["status"] == "delivered"
        (message,) = _messages(test_db, worker)
        assert message.sender_type == SenderType.USER
        assert message.sender_user_id is None
        assert message.content == (
            f'[From agent session "Ship the plan" ({starter.id})]\nLook at it'
        )
        assert message.message_metadata == {
            "from_session_id": str(starter.id),
            "from_session_title": "Ship the plan",
            "from_session_agent": starter.agent_type.name,
        }
        assert _status(test_db, worker) == AgentStatus.ACTIVE
        assert rpc.calls == []
        kinds = [payload["body"]["t"] for _, payload, _ in sockets.broadcasts]
        assert kinds == ["new-message", "instance-update"]
        for _, _, rooms in sockets.broadcasts:
            assert f"user:{user.id}:session:{worker.id}" in rooms

    def test_what_the_starter_sends_is_marked(
        self, client, test_db, starter, worker, sockets
    ):
        worker.instance_metadata = {STARTED_BY_SESSION_ID: str(starter.id)}
        test_db.commit()

        _send(client, worker, starter)
        _send(client, starter, worker)

        (instruction,) = _messages(test_db, worker)
        (report,) = _messages(test_db, starter)
        assert _metadata(instruction)["from_starter"] is True
        assert "from_starter" not in _metadata(report)

    def test_mid_turn_it_waits(self, client, test_db, user, starter, sockets, machine):
        busy = _session(test_db, user, AgentStatus.ACTIVE, machine=machine)
        sockets.connected.add(str(busy.id))

        _send(client, busy, starter)
        _send(client, busy, starter, content="And this")

        first, second = _messages(test_db, busy)
        assert _metadata(first)["queue"] == {"status": "queued"}
        assert _metadata(second)["queue"] == {"status": "queued"}

    def test_stopped_session_is_resumed_without_a_prompt(
        self, client, test_db, starter, worker, machine, rpc
    ):
        response = _send(client, worker, starter)

        assert response.json()["status"] == "resumed"
        ((_, machine_id, method, params),) = rpc.calls
        assert (machine_id, method) == (str(machine.id), "spawn-session")
        assert params["resume"] == {"agent_instance_id": str(worker.id)}
        assert params["directory"] == "/home/me/repo"
        assert "prompt" not in params["metadata"]
        (message,) = _messages(test_db, worker)
        assert _metadata(message)["queue"] == {"status": "queued"}

    def test_daemon_finds_it_running_after_all(self, client, starter, worker, rpc):
        rpc.result = {"already_running": True}

        assert _send(client, worker, starter).json()["status"] == "delivered"

    def test_offline_machine_keeps_the_message(
        self, client, test_db, starter, worker, rpc
    ):
        rpc.error = RpcError("no_handler")

        body = _send(client, worker, starter).json()

        assert (body["status"], body["detail"]) == ("stored", "machine offline")
        assert len(_messages(test_db, worker)) == 1
        assert _status(test_db, worker) == AgentStatus.AWAITING_INPUT

    def test_starting_session_reads_it_once_it_is_up(
        self, client, test_db, user, starter, machine, rpc
    ):
        starting = _session(test_db, user, AgentStatus.STARTING, machine=machine)

        assert _send(client, starting, starter).json()["status"] == "delivered"
        assert rpc.calls == []

    def test_archived_session_only_keeps_it(
        self, client, test_db, user, starter, sockets, machine, rpc
    ):
        archived = _session(test_db, user, AgentStatus.COMPLETED, machine=machine)
        sockets.connected.add(str(archived.id))

        body = _send(client, archived, starter).json()

        assert body["status"] == "stored"
        assert "archived" in body["detail"]
        assert _status(test_db, archived) == AgentStatus.COMPLETED
        assert rpc.calls == []
        (message,) = _messages(test_db, archived)
        assert "queue" not in _metadata(message)
        ((_, _, rooms),) = sockets.broadcasts
        assert not any(":session:" in room for room in rooms)

    def test_cancels_a_pending_archive(self, client, test_db, starter, worker, sockets):
        sockets.connected.add(str(worker.id))
        request_archive_after_turn(worker)
        test_db.commit()

        _send(client, worker, starter)

        test_db.expire_all()
        assert test_db.get(AgentInstance, worker.id).instance_metadata is None

    def test_repeated_event_key_is_dropped(
        self, client, test_db, starter, worker, sockets
    ):
        sockets.connected.add(str(worker.id))
        body = {
            "event_key": "w:turn_ended:1",
            "session_event": "turn_ended",
            "event_detail": "All green.",
        }

        first = _send(client, worker, starter, **body).json()
        again = _send(client, worker, starter, **body).json()

        assert again == {
            "message_id": first["message_id"],
            "status": "duplicate",
            "detail": None,
            "open_prompt_id": None,
        }
        (message,) = _messages(test_db, worker)
        assert _metadata(message)["session_event"] == "turn_ended"
        assert _metadata(message)["session_event_detail"] == "All green."


class TestRefusals:
    def test_itself(self, client, starter):
        assert _send(client, starter, starter).status_code == 400

    def test_deleted_target(self, client, test_db, user, starter):
        deleted = _session(test_db, user, AgentStatus.DELETED)

        assert _send(client, deleted, starter).status_code == 404

    @pytest.mark.parametrize("foreign", ["target", "sender"])
    def test_another_users_session(self, client, test_db, starter, worker, foreign):
        other = User(id=uuid4(), email="other@example.com", display_name="Other")
        test_db.add(other)
        test_db.commit()
        theirs = _session(test_db, other)

        target, sender = (theirs, starter) if foreign == "target" else (worker, theirs)
        response = _send(client, target, sender)

        assert response.status_code == 404
        assert _messages(test_db, target) == []

    @pytest.mark.parametrize(
        "body", [{"content": "  \n"}, {"session_event": "on_fire"}]
    )
    def test_malformed(self, client, starter, worker, body):
        assert _send(client, worker, starter, **body).status_code == 422


class TestOpenPrompt:
    @pytest.fixture
    def prompt_id(self, test_db, worker, sockets) -> UUID:
        sockets.connected.add(str(worker.id))
        return _ask(test_db, worker)

    def test_a_message_leaves_it_open(
        self, client, test_db, starter, worker, prompt_id
    ):
        response = _send(client, worker, starter)

        assert response.json()["status"] == "delivered"
        assert response.json()["open_prompt_id"] == str(prompt_id)
        assert _status(test_db, worker) == AgentStatus.AWAITING_INPUT
        assert _metadata(_messages(test_db, worker)[-1])["queue"] == {
            "status": "queued"
        }
        assert (
            _send(
                client, worker, starter, content="Allow once", answers=str(prompt_id)
            ).status_code
            == 200
        )

    def test_the_answer_goes_in_as_given(
        self, client, test_db, starter, worker, prompt_id
    ):
        response = _send(
            client, worker, starter, content="Allow once", answers=str(prompt_id)
        )

        assert response.json()["status"] == "delivered"
        assert response.json()["open_prompt_id"] is None
        answer = _messages(test_db, worker)[-1]
        assert answer.content == "Allow once"
        assert _metadata(answer)["answers"] == str(prompt_id)
        assert "queue" not in _metadata(answer)
        assert _status(test_db, worker) == AgentStatus.ACTIVE

    def test_only_the_first_answer_counts(self, client, starter, worker, prompt_id):
        body = {"content": "Allow once", "answers": str(prompt_id)}

        assert _send(client, worker, starter, **body).status_code == 200
        assert _send(client, worker, starter, **body).status_code == 409

    @pytest.mark.parametrize(
        ("reply", "expected"),
        [
            ("Deny", 409),
            ('Stop current task. {"type":"control","setting":"interrupt"}', 409),
            ('Use it. {"type":"control","setting":"model","value":"x"}', 200),
        ],
    )
    def test_after_the_user_wrote(
        self, client, test_db, starter, worker, prompt_id, reply, expected
    ):
        test_db.add(
            Message(
                agent_instance_id=worker.id,
                sender_type=SenderType.USER,
                content=reply,
                created_at=datetime.now(timezone.utc) + timedelta(seconds=1),
            )
        )
        test_db.commit()

        response = _send(
            client, worker, starter, content="Allow once", answers=str(prompt_id)
        )

        assert response.status_code == expected

    def test_a_stopped_session_has_nothing_to_answer(
        self, client, starter, worker, prompt_id, sockets, rpc
    ):
        sockets.connected.clear()

        response = _send(
            client, worker, starter, content="Allow once", answers=str(prompt_id)
        )

        assert response.status_code == 409
        assert rpc.calls == []

    def test_a_message_marked_at_turn_end_is_not_a_prompt(
        self, client, test_db, starter, worker, sockets, prompt_id
    ):
        reply = create_agent_message(test_db, worker.id, "All done.")
        test_db.commit()
        client.patch(
            f"/api/v1/messages/{reply.id}/request-input", json={"turn_end": True}
        )

        refused = _send(client, worker, starter, content="yes", answers=str(reply.id))
        _send(client, worker, starter)

        assert refused.status_code == 409
        assert _status(test_db, worker) == AgentStatus.ACTIVE

    def test_the_terminal_wrapper_marks_its_prompts_afterwards(
        self, client, test_db, starter, worker, sockets
    ):
        sockets.connected.add(str(worker.id))
        prompt = create_agent_message(
            test_db, worker.id, "Run it?\n\n[OPTIONS]\n1. Yes\n2. No\n[/OPTIONS]"
        )
        test_db.commit()
        client.patch(f"/api/v1/messages/{prompt.id}/request-input")

        test_db.expire_all()
        metadata = test_db.get(AgentInstance, worker.id).instance_metadata
        assert metadata[OPEN_PROMPT] == str(prompt.id)


class TestLaunchPrompt:
    def _post(self, client, worker, sender_id) -> None:
        response = client.post(
            "/api/v1/messages/user",
            json={
                "agent_instance_id": str(worker.id),
                "content": format_session_message(str(sender_id), "Plan", "Build it"),
                "mark_as_read": False,
            },
        )
        assert response.status_code == 200

    @pytest.fixture(autouse=True)
    def titles(self, monkeypatch, db_session_factory) -> list[str]:
        import servers.api.routers as routers
        import servers.shared.db.queries as queries

        seen: list[str] = []
        monkeypatch.setattr(routers, "SessionLocal", db_session_factory)
        monkeypatch.setattr(queries, "generate_conversation_title", seen.append)
        return seen

    def test_carries_the_starter_and_titles_from_the_body(
        self, client, test_db, user, starter, titles
    ):
        fresh = _session(test_db, user, AgentStatus.ACTIVE)

        self._post(client, fresh, starter.id)

        (message,) = _messages(test_db, fresh)
        assert message.message_metadata == {
            "from_session_id": str(starter.id),
            "from_session_title": "Ship the plan",
            "from_session_agent": starter.agent_type.name,
        }
        assert titles == ["Build it"]

    def test_an_unknown_starter_does_not_stop_the_launch(
        self, client, test_db, user, starter
    ):
        fresh = _session(test_db, user, AgentStatus.ACTIVE)

        self._post(client, fresh, uuid4())

        (message,) = _messages(test_db, fresh)
        assert message.message_metadata is None


@pytest.mark.asyncio
async def test_a_waiting_question_is_not_answered_by_a_session_message(
    client, test_db, starter, worker, sockets
):
    sockets.connected.add(str(worker.id))
    question_id = _ask(test_db, worker)

    _send(client, worker, starter)
    assert await wait_for_answer(test_db, question_id, timeout_seconds=1) is None

    _send(client, worker, starter, content="blue", answers=str(question_id))
    assert await wait_for_answer(test_db, question_id, timeout_seconds=1) == "blue"
