"""The calls an ACP runner makes when a turn fails, in each order.

A turn's last message has to be the one marked as asking for input: an agent
message that doesn't ask for it sets the session working again.
"""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from servers.api import routers
from servers.api.auth import get_current_user_id
from servers.api.routers import agent_router
from shared.database.enums import AgentStatus
from shared.database.models import User
from shared.database.session import get_db


@pytest.fixture
def client(test_db, monkeypatch) -> TestClient:
    monkeypatch.setattr(routers, "send_message_notifications", _no_push)
    app = FastAPI()
    app.include_router(agent_router, prefix="/api/v1")

    def override_get_db():
        yield test_db

    app.dependency_overrides[get_db] = override_get_db
    user_id = test_db.query(User).first().id
    app.dependency_overrides[get_current_user_id] = lambda: str(user_id)
    return TestClient(app, raise_server_exceptions=False)


async def _no_push(**_) -> None:
    return None


def _post(client: TestClient, instance, content: str) -> str:
    response = client.post(
        "/api/v1/messages/agent",
        json={"agent_instance_id": str(instance.id), "content": content},
    )
    assert response.status_code == 200, response.text
    return response.json()["message_id"]


def _wait(client: TestClient, instance, message_id: str) -> None:
    status = client.put(
        f"/api/v1/agent-instances/{instance.id}/status",
        json={"status": "AWAITING_INPUT"},
    )
    assert status.status_code == 200, status.text
    marked = client.patch(f"/api/v1/messages/{message_id}/request-input")
    assert marked.status_code == 200, marked.text


def _status(test_db, instance) -> AgentStatus:
    test_db.refresh(instance)
    return instance.status


def test_failure_message_then_the_wait_on_it_leaves_the_session_waiting(
    client, test_db, test_agent_instance
):
    _post(client, test_agent_instance, "Looking at it.")

    failure = _post(client, test_agent_instance, "Prompt failed: Broken pipe")
    _wait(client, test_agent_instance, failure)

    assert _status(test_db, test_agent_instance) == AgentStatus.AWAITING_INPUT


def test_the_wait_then_the_failure_message_leaves_it_working(
    client, test_db, test_agent_instance
):
    earlier = _post(client, test_agent_instance, "Looking at it.")

    _wait(client, test_agent_instance, earlier)
    _post(client, test_agent_instance, "Prompt failed: Broken pipe")

    assert _status(test_db, test_agent_instance) == AgentStatus.ACTIVE
