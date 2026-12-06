"""Text Postgres can't store, sent to the agent server.

A lone UTF-16 surrogate (`"\\udc80"`) can't be encoded as UTF-8 and Postgres
refuses NUL (`"\\u0000"`) in text, so either one in a message failed the insert
and the message was lost. An agent's output can carry both (a tool printing
binary, bytes decoded with `surrogateescape`). Message content now arrives
with each one replaced by U+FFFD, on every route that takes it: an agent
message, a user message and an imported session's history. A field that
refuses the text instead answers with a 422 whose body can be sent.

The bodies are sent as raw JSON text because httpx encodes `json=` to UTF-8
itself and would fail on the surrogate before the request left the test.
"""

import json
from datetime import datetime, timezone
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from servers.api.auth import get_current_user_id
from servers.api.routers import agent_router
from servers.api.session_imports import import_router
from shared.database.models import Machine, Message, User
from shared.database.session import get_db
from shared.validation_errors import install_validation_error_handler

REPLACEMENT = "�"
JSON_HEADERS = {"Content-Type": "application/json"}
UNSTORABLE = pytest.mark.parametrize(
    "escaped", ["\\udc80", "\\u0000"], ids=["lone-surrogate", "nul"]
)


def _raw(payload: dict, *, insert: str = "") -> dict:
    """Keyword arguments for a request whose JSON body is `payload`, with
    `insert` (an escape such as `\\udc80`) spliced verbatim into each `@@`."""
    text = json.dumps(payload).replace("@@", insert)
    json.loads(text)  # the test's own body must at least be valid JSON
    return {"content": text, "headers": JSON_HEADERS}


@pytest.fixture
def user(test_db) -> User:
    return test_db.query(User).first()


@pytest.fixture
def client(test_db, user) -> TestClient:
    app = FastAPI()
    app.include_router(agent_router, prefix="/api/v1")
    app.include_router(import_router, prefix="/api/v1")
    # The real `servers.app` installs it; without it a refused surrogate is
    # still a 500 here.
    install_validation_error_handler(app)

    def override_get_db():
        yield test_db

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user_id] = lambda: str(user.id)
    return TestClient(app, raise_server_exceptions=False)


def _stored(test_db, instance_id) -> list[str]:
    test_db.expire_all()
    rows = (
        test_db.query(Message)
        .filter(Message.agent_instance_id == instance_id)
        .order_by(Message.created_at)
        .all()
    )
    return [row.content for row in rows]


@UNSTORABLE
def test_agent_message(client, test_db, test_agent_instance, escaped):
    body = {
        "agent_instance_id": str(test_agent_instance.id),
        "content": "tool output: @@ done",
        "send_email": False,
        "send_sms": False,
        "send_push": False,
    }

    resp = client.post("/api/v1/messages/agent", **_raw(body, insert=escaped))

    assert resp.status_code == 200, resp.text
    assert _stored(test_db, test_agent_instance.id) == [
        f"tool output: {REPLACEMENT} done"
    ]


@UNSTORABLE
def test_user_message(client, test_db, test_agent_instance, escaped):
    body = {"agent_instance_id": str(test_agent_instance.id), "content": "go @@ on"}

    resp = client.post("/api/v1/messages/user", **_raw(body, insert=escaped))

    assert resp.status_code == 200, resp.text
    assert _stored(test_db, test_agent_instance.id) == [f"go {REPLACEMENT} on"]


@UNSTORABLE
def test_imported_history(client, test_db, user, escaped):
    machine = Machine(id=uuid4(), user_id=user.id, hostname="alpha.local")
    test_db.add(machine)
    test_db.commit()
    body = {
        "machine_id": str(machine.id),
        "agent": "claude",
        "native_session_id": str(uuid4()),
        "project": "/home/alpha/repo",
        "messages": [
            {
                "sender": "agent",
                "content": "read @@ bytes",
                "created_at": datetime(2026, 1, 2, tzinfo=timezone.utc).isoformat(),
            }
        ],
    }

    resp = client.post("/api/v1/agent-instances/import", **_raw(body, insert=escaped))

    assert resp.status_code == 200, resp.text
    instance_id = resp.json()["agent_instance_id"]
    assert _stored(test_db, instance_id) == [f"read {REPLACEMENT} bytes"]


def test_a_refused_lone_surrogate_is_a_422(client, user, test_db):
    """`native_session_id` has a length limit, so pydantic refuses a lone
    surrogate in it rather than passing it on."""
    machine = Machine(id=uuid4(), user_id=user.id, hostname="alpha.local")
    test_db.add(machine)
    test_db.commit()
    body = {
        "machine_id": str(machine.id),
        "agent": "claude",
        "native_session_id": "abc@@",
        "project": "/home/alpha/repo",
    }

    resp = client.post("/api/v1/agent-instances/import", **_raw(body, insert="\\udc80"))

    assert resp.status_code == 422, resp.text
    (error,) = resp.json()["detail"]
    assert error["loc"] == ["body", "native_session_id"]
    assert error["input"] == f"abc{REPLACEMENT}"
