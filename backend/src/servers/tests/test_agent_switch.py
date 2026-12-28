import asyncio
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import servers.agent_switch as agent_switch
import servers.session_starts as session_starts
import servers.shared.db.queries as queries
from protocol.agent_switch import AGENTS_BEFORE_KEY, SWITCH_KEY, TAKE_OVER_METHOD
from servers.api.agent_switch import agent_switch_router
from servers.api.auth import get_current_user_id
from shared.database.agent_profile_models import AgentProfile
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, AgentType, Machine, Message, User
from shared.websocket.rpc import RpcError

# The switch opens and commits its own sessions.
pytestmark = pytest.mark.committed_db

TO_CODEX = {"agent": "codex", "model": "gpt-9", "effort": "high", "mode": "ask"}


class FakeSockets:
    def __init__(self) -> None:
        self.broadcasts: list[tuple[dict, list[str]]] = []

    def broadcast_update(self, _user_id: str, payload: dict, rooms: list[str]) -> None:
        self.broadcasts.append((payload, rooms))

    def bodies(self, kind: str) -> list[dict]:
        return [p["body"] for p, _ in self.broadcasts if p["body"]["t"] == kind]


class FakeRpc:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.result: Any = {}
        self.error: RpcError | None = None

    async def call(self, _user, _machine, method, params, timeout):
        self.calls.append((method, params))
        if self.error is not None:
            raise self.error
        return self.result

    @property
    def token(self) -> str:
        return self.calls[-1][1]["resume"]["take_over"]


@pytest.fixture
def user(test_db) -> User:
    return test_db.query(User).first()


@pytest.fixture
def sockets(monkeypatch, db_session_factory) -> FakeSockets:
    fake = FakeSockets()
    monkeypatch.setattr(agent_switch, "SessionLocal", db_session_factory)
    monkeypatch.setattr(agent_switch, "connection_manager", fake)
    monkeypatch.setattr(
        agent_switch, "resume_instructions_blocking", lambda *_: "Be brief."
    )
    return fake


@pytest.fixture
def rpc(monkeypatch) -> FakeRpc:
    fake = FakeRpc()
    monkeypatch.setattr(agent_switch.rpc_router, "call", fake.call)
    return fake


@pytest.fixture
def client(user, sockets, rpc):
    app = FastAPI()
    app.include_router(agent_switch_router, prefix="/api/v1")
    app.dependency_overrides[get_current_user_id] = lambda: str(user.id)
    # Entered, so that the launch started by one request outlives it.
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def session(test_db, user) -> AgentInstance:
    machine = Machine(id=uuid4(), user_id=user.id, display_name="Mac")
    test_db.add(machine)
    test_db.flush()
    row = AgentInstance(
        id=uuid4(),
        agent_type_id=test_db.query(AgentType).first().id,
        user_id=user.id,
        status=AgentStatus.ACTIVE,
        name="Fix the login",
        started_at=datetime.now(timezone.utc),
        machine_id=machine.id,
        project="~/repo",
        home_dir="/home/me",
        session_config={"agent": "claude", "model": "opus", "available_models": []},
        instance_metadata={"usage": {"five_hour": 100}, "source": "app"},
        rate_limited_until=datetime.now(timezone.utc) + timedelta(hours=1),
    )
    test_db.add(row)
    test_db.commit()
    return row


@pytest.fixture
def say(test_db, session):
    clock = datetime.now(timezone.utc) - timedelta(hours=1)

    def add(content: str, sender=SenderType.USER, **metadata) -> Message:
        nonlocal clock
        clock += timedelta(seconds=1)
        row = Message(
            agent_instance_id=session.id,
            sender_type=sender,
            content=content,
            created_at=clock,
            message_metadata=metadata or None,
        )
        test_db.add(row)
        test_db.commit()
        return row

    return add


def _switch(client: TestClient, session: AgentInstance, message: Message) -> str:
    response = client.post(
        f"/api/v1/agent-instances/{session.id}/switch-agent",
        json={"message_id": str(message.id)},
    )
    assert response.status_code == 200, response.text
    return response.json()["state"]


def _take_over(client: TestClient, session: AgentInstance, token: str, **body):
    return client.post(
        f"/api/v1/agent-instances/{session.id}/take-over",
        json={
            "token": token,
            "agent_type": "codex",
            "session_config": {"agent": "codex", "model": "gpt-9"},
            **body,
        },
    )


def _until_launched(rpc: FakeRpc, calls: int = 1) -> None:
    deadline = time.monotonic() + 5
    while len(rpc.calls) < calls:
        assert time.monotonic() < deadline, "the machine was never asked"
        time.sleep(0.01)


def _reload(test_db, row):
    test_db.expire_all()
    test_db.refresh(row)
    return row


def test_the_machine_is_asked_once_to_launch_the_other_agent(
    client, rpc, session, say, test_db
):
    message = say("go on", run_with=TO_CODEX, queue={"status": "queued"})

    assert _switch(client, session, message) == "starting"
    assert _switch(client, session, message) == "starting"
    _until_launched(rpc)

    assert len(rpc.calls) == 1
    method, params = rpc.calls[0]
    assert method == TAKE_OVER_METHOD
    assert params == {
        "directory": "/home/me/repo",
        "agent": "codex",
        "resume": {"agent_instance_id": str(session.id), "take_over": rpc.token},
        "metadata": {
            "model": "gpt-9",
            "reasoning_effort": "high",
            "permission_mode": "ask",
            "system_prompt": "Be brief.",
        },
    }
    assert _reload(test_db, message).message_metadata["queue"]["status"] == "consumed"


def test_the_new_agent_takes_the_session_over(
    client, rpc, sockets, session, say, test_db
):
    say("Fix the login")
    say("Fixed it.", SenderType.AGENT)
    message = say("go on", run_with=TO_CODEX, queue={"status": "queued"})
    say("Allow once")
    waiting = say("and the logout", queue={"status": "queued"})
    say("forget it", queue={"status": "cancelled"})
    _switch(client, session, message)
    _until_launched(rpc)
    sockets.broadcasts.clear()

    taken_over = _take_over(client, session, rpc.token).json()

    assert "User: Fix the login\nAgent: Fixed it.\n" in taken_over["history"]
    assert "go on" not in taken_over["history"]
    assert [body["id"] for body in taken_over["messages"]] == [
        str(message.id),
        str(waiting.id),
    ]
    row = _reload(test_db, session)
    assert row.agent_type.name == "codex"
    assert row.session_config == {"agent": "codex", "model": "gpt-9"}
    assert row.status == AgentStatus.ACTIVE
    assert row.rate_limited_until is None
    assert row.name == "Fix the login"
    assert row.instance_metadata["source"] == "app"
    assert SWITCH_KEY not in row.instance_metadata
    assert "usage" not in row.instance_metadata
    assert list(row.instance_metadata[AGENTS_BEFORE_KEY]) == ["claude"]
    (update,) = sockets.bodies("instance-update")
    assert update["user_agent_id"] == str(row.agent_type_id)
    assert update["session_config"]["agent"] == "codex"
    assert _switch(client, session, message) == "done"


def test_an_agent_that_comes_back_hears_only_what_it_missed(
    client, rpc, session, say, test_db
):
    session.instance_metadata = {"codex_thread_id": "thread-1"}
    session.session_config = {"agent": "codex"}
    test_db.commit()
    say("Fix the login")
    to_claude = say("review it", run_with={"agent": "claude"})
    _switch(client, session, to_claude)
    _until_launched(rpc)
    _take_over(
        client,
        session,
        rpc.token,
        agent_type="claude code",
        session_config={"agent": "claude"},
    )
    assert "codex_thread_id" not in _reload(test_db, session).instance_metadata

    now = datetime.now(timezone.utc)
    for sender, content in ((SenderType.AGENT, "Looks good."), (SenderType.USER, "ok")):
        test_db.add(
            Message(
                agent_instance_id=session.id,
                sender_type=sender,
                content=content,
                created_at=now + timedelta(seconds=1),
            )
        )
    back = Message(
        agent_instance_id=session.id,
        sender_type=SenderType.USER,
        content="ship it",
        created_at=now + timedelta(seconds=2),
        message_metadata={"run_with": TO_CODEX},
    )
    test_db.add(back)
    test_db.commit()
    _switch(client, session, back)
    _until_launched(rpc, 2)
    assert rpc.calls[1][1]["resume"]["agent_session_id"] == "thread-1"

    history = _take_over(client, session, rpc.token, remembers=True).json()["history"]

    assert "Looks good." in history
    assert "Fix the login" not in history
    metadata = _reload(test_db, session).instance_metadata
    assert metadata["codex_thread_id"] == "thread-1"
    assert list(metadata[AGENTS_BEFORE_KEY]) == ["claude"]


def test_claude_comes_back_to_the_conversation_it_last_had(
    client, rpc, session, say, test_db
):
    session.instance_metadata = {"claude_session_id": "since-it-started-afresh"}
    test_db.commit()
    _switch(client, session, say("ask Codex", run_with=TO_CODEX))
    _until_launched(rpc)
    _take_over(client, session, rpc.token)
    assert "claude_session_id" not in _reload(test_db, session).instance_metadata

    _switch(client, session, say("and back", run_with={"agent": "claude"}))
    _until_launched(rpc, 2)

    resume = rpc.calls[1][1]["resume"]
    assert resume["agent_session_id"] == "since-it-started-afresh"


@pytest.mark.parametrize(
    ("result", "error", "reason"),
    [
        (
            {"error": "Couldn't start the session: Codex isn't signed in."},
            None,
            "Codex isn't signed in.",
        ),
        (
            {},
            RpcError("no_handler"),
            "Vicoa on that computer isn't running, or is too old for this.",
        ),
    ],
)
def test_a_failed_start_is_told_and_the_session_stays(
    client, rpc, sockets, session, say, test_db, result, error, reason
):
    rpc.result, rpc.error = result, error
    message = say("go on", run_with=TO_CODEX)

    _switch(client, session, message)
    deadline = time.monotonic() + 5
    while (state := _switch(client, session, message)) == "starting":
        assert time.monotonic() < deadline
        time.sleep(0.01)

    assert state == "failed"
    (notice,) = sockets.bodies("new-message")
    assert notice["content"] == (
        f"Couldn't switch to Codex. {reason}\n\n"
        "Send your message again to go on with Claude Code."
    )
    row = _reload(test_db, session)
    assert row.status == AgentStatus.AWAITING_INPUT
    assert row.session_config["agent"] == "claude"
    assert SWITCH_KEY not in row.instance_metadata
    assert _reload(test_db, message).message_metadata["run_with"]["failed"] is True
    assert _take_over(client, session, rpc.token).status_code == 409


def test_a_start_nobody_hears_from_again_is_given_up(
    client, rpc, session, say, test_db
):
    message = say("go on", run_with=TO_CODEX)
    session.instance_metadata = {
        SWITCH_KEY: {
            "token": "t",
            "message_id": str(message.id),
            "agent": "codex",
            "started_at": "2026-01-01T00:00:00",
        }
    }
    test_db.commit()

    assert _switch(client, session, message) == "failed"
    assert rpc.calls == []


def test_a_closed_session_is_not_taken_over(client, rpc, session, say, test_db):
    message = say("go on", run_with=TO_CODEX)
    _switch(client, session, message)
    _until_launched(rpc)
    _reload(test_db, session).status = AgentStatus.COMPLETED
    test_db.commit()

    assert _take_over(client, session, rpc.token).status_code == 409


@pytest.mark.parametrize(
    ("metadata", "state"),
    [
        ({"run_with": {"agent": "claude"}}, "done"),
        ({"run_with": {"model": "opus"}}, "done"),
        ({"run_with": TO_CODEX, "queue": {"status": "cancelled"}}, "failed"),
    ],
)
def test_nothing_starts_when_there_is_nothing_to_switch(
    client, rpc, session, say, metadata, state
):
    assert _switch(client, session, say("go on", **metadata)) == state
    assert rpc.calls == []


def test_another_users_session_is_not_found(client, session, say):
    message = say("go on", run_with=TO_CODEX)
    client.app.dependency_overrides[get_current_user_id] = lambda: str(uuid4())

    for path, body in (
        ("switch-agent", {"message_id": str(message.id)}),
        ("take-over", {"token": "t", "agent_type": "codex", "session_config": {}}),
    ):
        response = client.post(
            f"/api/v1/agent-instances/{session.id}/{path}", json=body
        )
        assert response.status_code == 404


def test_a_stopped_session_starts_on_the_agent_its_next_message_asks_for(
    sockets, session, say, user, test_db
):
    def waiting() -> UUID | None:
        return agent_switch.waiting_switch_blocking(user.id, session.id)

    answered = say("hello", run_with=TO_CODEX)
    session.last_read_message_id = answered.id
    test_db.commit()
    assert waiting() is None

    message = say("go on", run_with=TO_CODEX)
    assert waiting() == message.id


def test_a_message_for_the_agent_it_has_comes_first(sockets, session, say, user):
    say("one more thing")
    say("go on", run_with=TO_CODEX)

    assert agent_switch.waiting_switch_blocking(user.id, session.id) is None


def test_the_saved_agents_instructions_stay_on_another_agent(
    monkeypatch, db_session_factory, session, user, test_db
):
    monkeypatch.setattr(session_starts, "SessionLocal", db_session_factory)
    monkeypatch.setattr(session_starts, "resume_briefs_blocking", lambda *_: None)
    monkeypatch.setattr(queries, "SessionLocal", db_session_factory)
    profile = AgentProfile(
        id=uuid4(),
        user_id=user.id,
        name="Reviewer",
        agent="claude",
        system_prompt="You review.",
    )
    test_db.add(profile)
    test_db.flush()
    session.agent_profile_id = profile.id
    session.session_config = {"agent": "codex"}
    test_db.commit()

    told = session_starts.resume_instructions_blocking(user.id, session.id)
    assert told is not None and told.startswith("You review.")


def test_the_answer_does_not_wait_for_the_launch(
    client, monkeypatch, session, say, rpc
):
    async def hang(*_args, **_kwargs):
        await asyncio.Event().wait()

    monkeypatch.setattr(agent_switch.rpc_router, "call", hang)

    assert _switch(client, session, say("go on", run_with=TO_CODEX)) == "starting"
