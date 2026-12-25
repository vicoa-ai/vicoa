import threading
import time
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from servers.api import routers
from servers.api.auth import get_current_user_id
from servers.api.routers import agent_router
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, Message, User
from shared.database.session import get_db


def _client(db_for_request, user_id) -> TestClient:
    app = FastAPI()
    app.include_router(agent_router, prefix="/api/v1")
    app.dependency_overrides[get_db] = db_for_request
    app.dependency_overrides[get_current_user_id] = lambda: str(user_id)
    return TestClient(app, raise_server_exceptions=False)


@pytest.fixture
def client(test_db) -> TestClient:
    def override_get_db():
        yield test_db

    return _client(override_get_db, test_db.query(User).first().id)


@pytest.fixture
def broadcasts(monkeypatch) -> list:
    sent: list = []
    monkeypatch.setattr(
        routers, "_broadcast_new_message", lambda _db, message, _user: sent.append(1)
    )
    return sent


def _body(instance_id, message_id=None, content="Sure, going on.") -> dict:
    body = {"agent_instance_id": str(instance_id), "content": content}
    return body if message_id is None else {**body, "message_id": str(message_id)}


def _count(db, instance_id) -> int:
    return db.query(Message).filter(Message.agent_instance_id == instance_id).count()


def test_a_resend_is_stored_and_broadcast_once(
    client, test_db, test_agent_instance, broadcasts
):
    body = _body(test_agent_instance.id, uuid4())

    first = client.post("/api/v1/messages/agent", json=body)
    second = client.post("/api/v1/messages/agent", json=body)

    assert (first.status_code, second.status_code) == (200, 200)
    assert first.json()["message_id"] == body["message_id"]
    assert second.json() == {**first.json(), "queued_user_messages": []}
    assert _count(test_db, test_agent_instance.id) == 1
    assert len(broadcasts) == 1


def test_a_late_resend_leaves_a_finished_session_awaiting_input(
    client, test_db, test_agent_instance
):
    body = _body(test_agent_instance.id, uuid4())
    client.post("/api/v1/messages/agent", json=body)
    test_agent_instance.status = AgentStatus.AWAITING_INPUT
    test_db.commit()

    client.post("/api/v1/messages/agent", json=body)

    test_db.refresh(test_agent_instance)
    assert test_agent_instance.status == AgentStatus.AWAITING_INPUT


def test_without_an_id_every_send_is_a_message(client, test_db, test_agent_instance):
    for _ in range(2):
        body = _body(test_agent_instance.id)
        assert client.post("/api/v1/messages/agent", json=body).status_code == 200

    assert _count(test_db, test_agent_instance.id) == 2


def test_an_id_held_by_another_users_message_is_refused(
    client, test_db, test_agent_instance
):
    other = User(id=uuid4(), email="other@example.com", display_name="Other")
    test_db.add(other)
    test_db.flush()
    theirs = AgentInstance(
        id=uuid4(),
        user_id=other.id,
        agent_type_id=test_agent_instance.agent_type_id,
        status=AgentStatus.ACTIVE,
    )
    test_db.add(theirs)
    test_db.flush()
    message = Message(
        agent_instance_id=theirs.id, sender_type=SenderType.AGENT, content="theirs"
    )
    test_db.add(message)
    test_db.commit()
    message_id, their_instance_id = message.id, theirs.id

    response = client.post(
        "/api/v1/messages/agent", json=_body(test_agent_instance.id, message_id)
    )

    assert response.status_code == 409
    assert "theirs" not in response.text
    assert test_db.get(Message, message_id).agent_instance_id == their_instance_id


@pytest.mark.committed_db
def test_a_resend_while_the_first_is_still_writing(
    test_db, test_engine, test_agent_instance
):
    def new_session():
        with Session(test_engine) as db:
            yield db

    instance_id, message_id = test_agent_instance.id, uuid4()
    client = _client(new_session, test_agent_instance.user_id)
    test_db.commit()
    responses: list = []
    with Session(test_engine) as first_request:
        first_request.add(
            Message(
                id=message_id,
                agent_instance_id=instance_id,
                sender_type=SenderType.AGENT,
                content="Sure, going on.",
            )
        )
        first_request.flush()
        resend = threading.Thread(
            target=lambda: responses.append(
                client.post(
                    "/api/v1/messages/agent", json=_body(instance_id, message_id)
                )
            )
        )
        resend.start()
        time.sleep(0.5)
        assert resend.is_alive(), "the resend should wait for the first write"
        first_request.commit()
        resend.join(timeout=10)

    assert responses[0].status_code == 200
    assert responses[0].json()["message_id"] == str(message_id)
    assert _count(test_db, instance_id) == 1
