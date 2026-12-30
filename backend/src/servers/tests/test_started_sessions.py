from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import servers.session_starts as session_starts
from protocol.session_messages import format_session_message, parse_session_message
from servers.api import routers
from servers.api.auth import get_current_user_id
from servers.api.instances import instance_router
from servers.api.routers import agent_router
from servers.scheduler import session_dispatch, task_dispatcher
from servers.session_starts import (
    resume_briefs_blocking,
    resume_instructions_blocking,
)
from servers.shared.db import queries
from servers.shared.db.queries import create_agent_message, create_user_message
from shared.agent_instructions import agent_instructions
from shared.config.settings import settings
from shared.database.agent_instances import note_stopped_with_starter
from shared.database.agent_profile_models import AgentProfile
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import (
    AgentInstance,
    AgentType,
    Machine,
    MachineSpawnRequest,
    Message,
    User,
)
from shared.database.session import get_db
from shared.websocket.connection_manager import Connection, connection_manager
from shared.started_session_prompt import started_session_brief

# Starts from several connections at once have to see each other's rows.
pytestmark = pytest.mark.committed_db

CAPABILITIES = ["system-prompt", "worktree-spawn-request", "agent-commands"]


@pytest.fixture
def user(test_db) -> User:
    return test_db.query(User).first()


@pytest.fixture
def broadcasts(monkeypatch) -> list[dict]:
    sent: list[dict] = []
    monkeypatch.setattr(
        routers.connection_manager,
        "broadcast_update",
        lambda user_id, payload, rooms: sent.append(payload["body"]),
    )
    return sent


@pytest.fixture
def client(
    test_db, user, broadcasts, db_session_factory, monkeypatch
) -> Iterator[TestClient]:
    for module in (session_starts, task_dispatcher, session_dispatch, queries):
        monkeypatch.setattr(module, "SessionLocal", db_session_factory)

    def own_session() -> Iterator:
        with db_session_factory() as db:
            yield db

    user_id = str(user.id)
    app = FastAPI()
    app.include_router(agent_router, prefix="/api/v1")
    app.include_router(instance_router, prefix="/api/v1")
    app.dependency_overrides[get_db] = own_session
    app.dependency_overrides[get_current_user_id] = lambda: user_id
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def machine(test_db, user) -> Machine:
    row = Machine(
        id=uuid4(),
        user_id=user.id,
        display_name="desk",
        last_heartbeat_at=datetime.now(timezone.utc),
        machine_metadata={"capabilities": CAPABILITIES},
    )
    test_db.add(row)
    test_db.commit()
    return row


@pytest.fixture
def add_session(test_db, user, machine) -> Callable[..., AgentInstance]:
    def add(
        status: AgentStatus = AgentStatus.ACTIVE,
        starter: AgentInstance | None = None,
        **fields,
    ) -> AgentInstance:
        now = datetime.now(timezone.utc)
        row = AgentInstance(
            **{
                "id": uuid4(),
                "agent_type_id": test_db.query(AgentType).first().id,
                "user_id": user.id,
                "status": status,
                "started_at": now,
                "last_heartbeat_at": now,
                "machine_id": machine.id,
                "instance_metadata": (
                    {"started_by_session_id": str(starter.id)} if starter else None
                ),
                **fields,
            }
        )
        test_db.add(row)
        test_db.commit()
        return row

    return add


@pytest.fixture
def starter(add_session) -> AgentInstance:
    return add_session(name="Ship the plan")


def _start(client: TestClient, machine: Machine, **body):
    return client.post(
        f"/api/v1/machines/{machine.id}/spawn-requests",
        json={"directory": "/code", "agent": "claude", **body},
    )


def _requested(test_db, response) -> tuple[AgentInstance, dict]:
    assert response.status_code == 201, response.text
    test_db.expire_all()
    spawn = test_db.get(MachineSpawnRequest, UUID(response.json()["request_id"]))
    return (
        test_db.get(AgentInstance, UUID(response.json()["agent_instance_id"])),
        spawn.request_metadata,
    )


def _write(
    test_db, to: AgentInstance, sender: AgentInstance | None, **metadata
) -> None:
    if sender is not None:
        metadata = {"from_session_id": str(sender.id), **metadata}
    test_db.add(
        Message(
            agent_instance_id=to.id,
            sender_type=SenderType.USER,
            content="note",
            message_metadata=metadata or None,
            created_at=datetime.now(timezone.utc),
        )
    )
    test_db.commit()


class TestStarting:
    def test_the_link_outlives_registration_and_updates(
        self, client, test_db, machine, starter
    ):
        session, _ = _requested(
            test_db, _start(client, machine, started_by_session_id=str(starter.id))
        )

        registered = client.post(
            "/api/v1/agent-instances",
            json={
                "agent_type": "claude",
                "agent_instance_id": str(session.id),
                "transport": "ws",
            },
        )
        patched = client.patch(
            f"/api/v1/agent-instances/{session.id}",
            json={"instance_metadata": {"usage": {"used": 1}}},
        )

        assert (registered.status_code, patched.status_code) == (201, 200)
        test_db.refresh(session)
        assert session.instance_metadata == {
            "started_by_session_id": str(starter.id),
            "transport": "ws",
            "usage": {"used": 1},
        }

    def test_it_is_told_who_started_it_after_its_profile(
        self, client, test_db, user, machine, starter
    ):
        profile = AgentProfile(
            id=uuid4(),
            user_id=user.id,
            name="Reviewer",
            agent="claude",
            config={"agent": "claude"},
            system_prompt="Prefer small diffs.",
        )
        test_db.add(profile)
        test_db.commit()

        _, metadata = _requested(
            test_db,
            _start(
                client,
                machine,
                prompt="Review it",
                agent_profile_id=str(profile.id),
                started_by_session_id=str(starter.id),
            ),
        )

        told = agent_instructions(
            test_db, starter.user_id, profile, machine_id=machine.id
        )
        assert "`vicoa agent remember" in told
        assert "Prefer small diffs." in told
        assert metadata["system_prompt"] == (
            f"{told}\n\n{started_session_brief(starter.id, 'Ship the plan')}"
        )
        assert metadata["prompt"] == format_session_message(
            str(starter.id), "Ship the plan", "Review it"
        )

    def test_a_daemon_without_instructions_gets_them_in_the_prompt(
        self, client, test_db, machine, starter
    ):
        machine.machine_metadata = {"capabilities": []}
        test_db.commit()

        _, metadata = _requested(
            test_db,
            _start(
                client,
                machine,
                prompt="Review it",
                started_by_session_id=str(starter.id),
            ),
        )

        assert "system_prompt" not in metadata
        header = parse_session_message(metadata["prompt"])
        assert header is not None and header.session_id == str(starter.id)
        assert header.body.startswith(
            started_session_brief(starter.id, "Ship the plan")
        )
        assert header.body.endswith("Review it")

    def test_a_start_by_the_user_is_left_alone(self, client, test_db, machine):
        session, metadata = _requested(
            test_db,
            _start(
                client,
                machine,
                prompt="Review it",
                metadata={"model": "opus"},
            ),
        )

        assert metadata == {"model": "opus", "prompt": "Review it"}
        assert session.instance_metadata == {"spawn_starting": True}

    def test_only_a_session_of_the_same_user_can_be_the_starter(
        self, client, test_db, machine, add_session
    ):
        other = User(id=uuid4(), email="other@example.com", display_name="Other")
        test_db.add(other)
        test_db.commit()
        theirs = add_session(user_id=other.id, machine_id=None)

        for starter_id in (theirs.id, uuid4()):
            response = _start(client, machine, started_by_session_id=str(starter_id))
            assert response.status_code == 404

        assert test_db.query(MachineSpawnRequest).count() == 0

    def test_a_new_worktree_is_passed_on(self, client, test_db, machine):
        worktree = {"new": True, "name": "fix-login"}
        _, metadata = _requested(
            test_db, _start(client, machine, metadata={"worktree": worktree})
        )
        assert metadata["worktree"] == worktree

    def test_a_daemon_that_cannot_make_worktrees_refuses(
        self, client, test_db, machine
    ):
        machine.machine_metadata = {"capabilities": ["system-prompt"]}
        test_db.commit()

        response = _start(client, machine, metadata={"worktree": {"new": True}})

        assert response.status_code == 409
        assert "Update it" in response.json()["detail"]
        assert test_db.query(MachineSpawnRequest).count() == 0

    def test_a_failed_start_says_why(
        self, client, test_db, machine, starter, broadcasts
    ):
        response = _start(client, machine, started_by_session_id=str(starter.id))
        session, _ = _requested(test_db, response)
        broadcasts.clear()

        client.patch(
            f"/api/v1/machines/{machine.id}/spawn-requests/"
            f"{response.json()['request_id']}",
            json={"status": "error", "message": "Directory not found"},
        )

        (update,) = broadcasts
        assert (update["id"], update["status"]) == (str(session.id), "FAILED")
        assert update["instance_metadata"]["start_error"] == "Directory not found"
        assert update["instance_metadata"]["started_by_session_id"] == str(starter.id)


class TestLimit:
    @pytest.fixture(autouse=True)
    def limit(self, monkeypatch) -> int:
        monkeypatch.setattr(settings, "session_run_max_running", 3)
        return 3

    def test_the_whole_chain_counts(self, client, machine, starter, add_session):
        child = add_session(starter=starter)
        grandchild = add_session(starter=child)
        add_session(starter=child, status=AgentStatus.STARTING)

        for source in (starter, child, grandchild):
            response = _start(client, machine, started_by_session_id=str(source.id))
            assert response.status_code == 409
            assert "3 sessions of this run" in response.json()["detail"]

    def test_only_running_sessions_count(
        self, client, test_db, user, machine, starter, add_session
    ):
        add_session(starter=starter)
        add_session(starter=starter, status=AgentStatus.AWAITING_INPUT)
        add_session(starter=starter, status=AgentStatus.COMPLETED)
        add_session(starter=starter, status=AgentStatus.FAILED)
        long_ago = datetime.now(timezone.utc) - timedelta(days=1)
        away = Machine(
            id=uuid4(),
            user_id=user.id,
            last_heartbeat_at=long_ago,
        )
        test_db.add(away)
        test_db.commit()
        add_session(starter=starter, machine_id=away.id, last_heartbeat_at=long_ago)
        # Other runs of the same user.
        add_session(starter=add_session())
        for _ in range(3):
            add_session()

        statuses = [
            _start(client, machine, started_by_session_id=str(starter.id)).status_code
            for _ in range(3)
        ]

        assert statuses == [201, 201, 409]

    def test_a_stopped_session_still_links_the_ones_below_it(
        self, client, machine, starter, add_session
    ):
        gone = add_session(starter=starter, status=AgentStatus.DELETED)
        for _ in range(3):
            add_session(starter=gone)

        response = _start(client, machine, started_by_session_id=str(starter.id))

        assert response.status_code == 409

    def test_simultaneous_starts_share_the_free_places(
        self, client, machine, starter, add_session
    ):
        child = add_session(starter=starter)

        with ThreadPoolExecutor(max_workers=6) as pool:
            responses = list(
                pool.map(
                    lambda source: _start(
                        client, machine, started_by_session_id=str(source.id)
                    ),
                    [starter, child] * 3,
                )
            )

        statuses = sorted(response.status_code for response in responses)
        assert statuses == [201, 201, 409, 409, 409, 409]

    def test_the_user_is_not_limited(self, client, machine):
        for _ in range(5):
            assert _start(client, machine).status_code == 201


class TestResume:
    def test_it_is_told_again_who_started_it(
        self, client, test_db, user, starter, add_session
    ):
        profile = AgentProfile(
            id=uuid4(),
            user_id=user.id,
            name="Reviewer",
            agent="claude",
            config={"agent": "claude"},
            system_prompt="Prefer small diffs.",
        )
        test_db.add(profile)
        test_db.commit()
        session = add_session(
            starter=starter,
            agent_profile_id=profile.id,
            session_config={"agent": "claude"},
        )
        brief = started_session_brief(starter.id, "Ship the plan")
        told = agent_instructions(
            test_db, user.id, profile, machine_id=session.machine_id
        )

        assert "`vicoa agent remember" in told
        assert resume_briefs_blocking(user.id, session.id) == brief
        assert resume_instructions_blocking(user.id, session.id) == (
            f"{told}\n\n{brief}"
        )

    def test_a_deleted_starter_is_not_brought_up(
        self, client, test_db, user, starter, add_session
    ):
        session = add_session(starter=starter)
        starter.status = AgentStatus.DELETED
        test_db.commit()

        assert resume_briefs_blocking(user.id, session.id) is None

    def test_an_ordinary_session_gets_nothing(self, client, user, starter):
        assert resume_instructions_blocking(user.id, starter.id) is None

    def test_the_rest_call_brings_them_back(
        self, client, machine, starter, add_session, monkeypatch
    ):
        session = add_session(starter=starter)
        calls: list[dict] = []

        async def call(
            user_id: str, machine_id: str, method: str, params: dict, **options
        ):
            calls.append(params)
            return {}

        monkeypatch.setattr(routers.rpc_router, "call", call)

        client.post(
            f"/api/v1/machines/{machine.id}/rpc",
            json={
                "method": "spawn-session",
                "params": {
                    "resume": {"agent_instance_id": str(session.id)},
                    "metadata": {"model": "opus"},
                },
            },
        )

        assert calls[0]["metadata"] == {
            "model": "opus",
            "system_prompt": started_session_brief(starter.id, "Ship the plan"),
        }


class TestStartedSessions:
    @staticmethod
    def _started(client: TestClient, starter: AgentInstance) -> list[dict]:
        response = client.get(f"/api/v1/agent-instances/{starter.id}/started-sessions")
        assert response.status_code == 200, response.text
        return response.json()

    def test_only_its_own_and_only_the_owner(
        self, client, test_db, starter, add_session
    ):
        first = add_session(starter=starter)
        second = add_session(starter=starter, status=AgentStatus.COMPLETED)
        add_session(starter=first)
        add_session(starter=starter, status=AgentStatus.DELETED)
        create_agent_message(test_db, first.id, "All done")
        test_db.commit()

        rows = self._started(client, starter)

        assert [row["row"]["id"] for row in rows] == [str(second.id), str(first.id)]
        assert rows[1]["row"]["live_state"]
        assert rows[1]["last_agent_message"]["content"] == "All done"
        assert rows[0]["last_agent_message"] is None
        other = User(id=uuid4(), email="other@example.com", display_name="Other")
        test_db.add(other)
        test_db.commit()
        theirs = add_session(user_id=other.id, machine_id=None)
        response = client.get(f"/api/v1/agent-instances/{theirs.id}/started-sessions")
        assert response.status_code == 404

    def test_awaited_from_the_launch_prompt_on(self, client, test_db, machine, starter):
        _requested(
            test_db,
            _start(client, machine, prompt="Go", started_by_session_id=str(starter.id)),
        )
        _requested(
            test_db, _start(client, machine, started_by_session_id=str(starter.id))
        )

        blank, prompted = self._started(client, starter)

        assert (prompted["awaited"], blank["awaited"]) == (True, False)
        assert prompted["asked_at"] is not None and blank["asked_at"] is None

    def test_a_report_or_an_ended_turn_settles_it(
        self, client, test_db, starter, add_session
    ):
        reported = add_session(starter=starter)
        ended = add_session(starter=starter)
        asking = add_session(starter=starter)
        asked_again = add_session(starter=starter)
        answered = add_session(starter=starter)
        for session in (reported, ended, asking, asked_again):
            _write(test_db, session, starter)
        _write(test_db, answered, starter, answers=str(uuid4()))
        _write(test_db, starter, reported)
        _write(test_db, starter, ended, session_event="turn_ended")
        _write(test_db, starter, asking, session_event="asks")
        _write(test_db, starter, asked_again)
        _write(test_db, asked_again, starter)

        awaited = {
            row["row"]["id"]: row["awaited"] for row in self._started(client, starter)
        }

        assert awaited == {
            str(reported.id): False,
            str(ended.id): False,
            str(asking.id): True,
            str(asked_again.id): True,
            str(answered.id): False,
        }

    def test_stopped_along_with_its_starter_it_owes_nothing(
        self, client, test_db, starter, add_session
    ):
        stopped = add_session(starter=starter)
        asked_again = add_session(starter=starter)
        for session in (stopped, asked_again):
            _write(test_db, session, starter)
            note_stopped_with_starter(session)
        test_db.commit()
        _write(test_db, asked_again, starter)

        awaited = {
            row["row"]["id"]: row["awaited"] for row in self._started(client, starter)
        }

        assert awaited == {str(stopped.id): False, str(asked_again.id): True}

    def test_list_filter(self, client, starter, add_session):
        child = add_session(starter=starter)
        add_session(starter=child)

        body = client.get(
            "/api/v1/agent-instances", params={"started_by": str(starter.id)}
        ).json()

        assert [item["id"] for item in body["items"]] == [str(child.id)]
        assert body["total"] == 1


class TestTurnEnds:
    @pytest.fixture(autouse=True)
    def notified(self, monkeypatch) -> list[UUID]:
        sent: list[UUID] = []

        async def send(*, instance_id: UUID, requires_user_input: bool, **_) -> None:
            if requires_user_input:
                sent.append(instance_id)

        monkeypatch.setattr(routers, "send_message_notifications", send)
        return sent

    @pytest.fixture
    def follow(self) -> Iterator[Callable[..., None]]:
        made: list[Connection] = []

        def connect(session: AgentInstance, *started: AgentInstance) -> None:
            conn = Connection(
                connection_id=uuid4().hex,
                user_id=str(session.user_id),
                scope="session-scoped",
                rooms=frozenset({f"user:{session.user_id}:session:{session.id}"}),
                instance_id=str(session.id),
                watches_started=True,
            )
            connection_manager.register(conn)
            made.append(conn)
            for one in started:
                connection_manager.watch_for_starter(str(session.id), str(one.id))

        yield connect
        for conn in made:
            connection_manager.unregister(conn)

    @staticmethod
    def _end_turn(client, test_db, session: AgentInstance, reply="Done") -> dict:
        """As headless Claude does."""
        message = create_agent_message(test_db, session.id, reply)
        test_db.commit()
        response = client.patch(
            f"/api/v1/messages/{message.id}/request-input", json={"turn_end": True}
        )
        assert response.status_code == 200, response.text
        test_db.refresh(session)
        assert session.status == AgentStatus.AWAITING_INPUT
        return session.instance_metadata or {}

    @staticmethod
    def _settle(client, test_db, session: AgentInstance, **body) -> dict:
        """As Codex does."""
        response = client.put(
            f"/api/v1/agent-instances/{session.id}/status",
            json={"status": "AWAITING_INPUT", **body},
        )
        assert response.status_code == 200, response.text
        test_db.refresh(session)
        return session.instance_metadata or {}

    def test_a_turn_its_starter_began_is_quiet(
        self, client, test_db, starter, add_session, follow, notified
    ):
        child = add_session(starter=starter)
        _write(test_db, child, starter)
        follow(starter, child)

        assert self._end_turn(client, test_db, child)["quiet_turn_end"] is True
        assert self._settle(client, test_db, child, turn_end=True)["quiet_turn_end"]
        assert notified == []

    def test_a_turn_the_user_began_is_not(
        self, client, test_db, starter, add_session, follow, notified
    ):
        child = add_session(starter=starter)
        follow(starter, child)
        _write(test_db, child, starter)
        self._end_turn(client, test_db, child)
        _write(test_db, child, None)

        metadata = self._end_turn(client, test_db, child)

        assert "quiet_turn_end" not in metadata
        assert notified == [child.id]

    def test_without_the_starter_the_user_is_told(
        self, client, test_db, starter, add_session, notified
    ):
        child = add_session(starter=starter)
        _write(test_db, child, starter)

        assert "quiet_turn_end" not in self._end_turn(client, test_db, child)
        assert notified == [child.id]

    def test_sessions_that_did_not_start_each_other_notify_as_ever(
        self, client, test_db, starter, add_session, follow, notified
    ):
        other = add_session()
        follow(starter)
        _write(test_db, other, starter)

        self._end_turn(client, test_db, other)

        assert notified == [other.id]

    def test_prompts_always_notify(
        self, client, test_db, starter, add_session, follow, notified
    ):
        child = add_session(starter=starter)
        _write(test_db, child, starter)
        follow(starter, child)

        # The terminal wrapper marks a prompt the way others end a turn.
        metadata = self._end_turn(
            client, test_db, child, "Run it?\n\n[OPTIONS]\n1. Yes\n2. No\n[/OPTIONS]"
        )
        assert "open_prompt" in metadata and "quiet_turn_end" not in metadata
        assert notified == [child.id]

    def test_a_prompt_after_a_quiet_turn_end(
        self, client, test_db, starter, add_session, follow, notified
    ):
        """ACP agents settle first, then post the prompt."""
        child = add_session(starter=starter)
        _write(test_db, child, starter)
        follow(starter, child)
        assert self._settle(client, test_db, child)["quiet_turn_end"] is True

        client.post(
            "/api/v1/messages/agent",
            json={
                "agent_instance_id": str(child.id),
                "agent_type": "claude",
                "content": "Run it?",
                "requires_user_input": True,
            },
        )

        assert notified == [child.id]
        metadata = self._settle(client, test_db, child)
        assert "open_prompt" in metadata and "quiet_turn_end" not in metadata

    def test_a_cut_short_turn_forgets_its_prompt(
        self, client, test_db, starter, add_session
    ):
        session = add_session()
        create_agent_message(test_db, session.id, "Run it?", requires_user_input=True)
        test_db.commit()
        test_db.add(
            Message(
                agent_instance_id=session.id,
                sender_type=SenderType.USER,
                content='{"type": "control", "setting": "interrupt"}',
                created_at=datetime.now(timezone.utc) + timedelta(minutes=1),
            )
        )
        test_db.commit()

        assert "open_prompt" not in self._settle(client, test_db, session)

    def test_a_starter_stays_quiet_until_the_last_one_is_done(
        self, client, test_db, starter, add_session, follow, notified
    ):
        first, last = add_session(starter=starter), add_session(starter=starter)
        follow(starter, first, last)
        _write(test_db, starter, None)
        _write(test_db, first, starter)
        _write(test_db, last, starter)

        # The user asked for it, so they hear that it is under way.
        assert self._end_turn(client, test_db, starter)["waiting_on_sessions"] is True
        assert notified == [starter.id]

        _write(test_db, starter, first, session_event="turn_ended")
        metadata = self._end_turn(client, test_db, starter)
        assert metadata["quiet_turn_end"] and metadata["waiting_on_sessions"]
        assert notified == [starter.id]

        # The last one has reported; its own turn is still running.
        _write(test_db, starter, last)
        metadata = self._end_turn(client, test_db, starter)
        assert not metadata.keys() & {"quiet_turn_end", "waiting_on_sessions"}
        assert notified == [starter.id, starter.id]

    def test_nobody_waits_for_a_session_that_will_not_report(
        self, client, test_db, starter, add_session, follow
    ):
        now = datetime.now(timezone.utc)
        child = add_session(starter=starter, status=AgentStatus.AWAITING_INPUT)
        _write(test_db, child, starter)

        def waiting() -> bool:
            test_db.commit()
            return "waiting_on_sessions" in self._end_turn(client, test_db, starter)

        assert not waiting()  # idle, and nobody to say so
        follow(starter, child)
        assert waiting()
        child.rate_limited_until = now + timedelta(hours=1)
        assert not waiting()
        child.rate_limited_until = now - timedelta(hours=1)
        assert waiting()
        child.last_heartbeat_at = now - timedelta(days=1)
        assert not waiting()
        child.last_heartbeat_at = now
        child.status = AgentStatus.REVIEWED
        assert waiting()
        child.status = AgentStatus.COMPLETED
        assert not waiting()

    def test_what_began_the_turn(
        self, client, test_db, starter, add_session, follow, notified
    ):
        child = add_session(starter=starter)
        follow(starter, child)
        _write(test_db, child, None)
        # Not read yet, so it didn't begin the turn that ends here.
        _write(test_db, child, starter, queue={"status": "queued"})
        _write(test_db, child, starter, answers=str(uuid4()))
        assert "quiet_turn_end" not in self._settle(client, test_db, child)

        _write(test_db, child, starter)
        test_db.add(
            Message(
                agent_instance_id=child.id,
                sender_type=SenderType.USER,
                content='{"type": "control", "setting": "model", "value": "opus"}',
                created_at=datetime.now(timezone.utc),
            )
        )
        test_db.commit()
        assert self._settle(client, test_db, child)["quiet_turn_end"] is True


class TestClosing:
    @staticmethod
    def _runner_exits(client, test_db, session: AgentInstance) -> dict:
        response = client.post(
            "/api/v1/sessions/end", json={"agent_instance_id": str(session.id)}
        )
        assert response.status_code == 200, response.text
        test_db.refresh(session)
        assert session.status == AgentStatus.COMPLETED
        return session.instance_metadata or {}

    def test_a_runner_that_exits_is_noted_until_the_next_user_message(
        self, client, test_db, add_session
    ):
        session = add_session()
        assert self._runner_exits(client, test_db, session)["runner_exited"] is True

        create_user_message(test_db, str(session.id), "Go on", str(session.user_id))
        assert "runner_exited" not in (session.instance_metadata or {})

    def test_not_when_the_session_was_archived_first(
        self, client, test_db, add_session
    ):
        session = add_session()
        session.status = AgentStatus.COMPLETED
        test_db.commit()
        assert "runner_exited" not in self._runner_exits(client, test_db, session)

    @pytest.mark.parametrize("archived", [True, False])
    def test_only_archiving_it_takes_the_sessions_it_started_along(
        self, client, test_db, starter, add_session, broadcasts, archived
    ):
        child = add_session(starter=starter)
        body = {
            "status": "COMPLETED",
            **({"archive_started": True} if archived else {}),
        }

        response = client.put(f"/api/v1/agent-instances/{starter.id}/status", json=body)

        assert response.status_code == 200, response.text
        test_db.refresh(child)
        assert (child.status == AgentStatus.COMPLETED) is archived
        told = {body["id"] for body in broadcasts}
        assert (str(child.id) in told) is archived
