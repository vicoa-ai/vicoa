"""A runner follows the sessions its own one started, over `/ws`.

Against a migrated database: `instance_metadata` is `json` there, and `jsonb`
where the tables come from the models.
"""

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from starlette.testclient import TestClient

from servers import watchers
from servers.api import ws_handler
from servers.api.ws_handler import ws_router
from servers.presence import presence, refresh_watchers
from servers.started_sessions import started_sessions
from shared.auth.tokens import TokenClaims
from shared.database import AgentInstance, AgentType, Machine, User
from shared.database.enums import AgentStatus
from shared.database.session import SessionLocal
from shared.database.session_runs import sessions_below
from shared.websocket.connection_manager import Connection, connection_manager
from shared.websocket.envelope import build_instance_update
from shared.websocket.protocol import watcher_room

pytestmark = pytest.mark.integration


@dataclass
class World:
    owner: UUID
    agent_type: UUID
    machine: UUID
    starter: UUID

    def add(self, starter: UUID | None, status: AgentStatus, **fields) -> UUID:
        id_ = uuid4()
        now = datetime.now(timezone.utc)
        with SessionLocal() as db:
            db.add(
                AgentInstance(
                    id=id_,
                    agent_type_id=self.agent_type,
                    user_id=self.owner,
                    machine_id=self.machine,
                    status=status,
                    started_at=now,
                    last_heartbeat_at=now,
                    home_dir="/home/me",
                    instance_metadata=(
                        {"started_by_session_id": str(starter)} if starter else None
                    ),
                    **fields,
                )
            )
            db.commit()
        return id_


@pytest.fixture
def world() -> Iterator[World]:
    owner, agent_type, machine = uuid4(), uuid4(), uuid4()
    with SessionLocal() as db:
        db.add(User(id=owner, email=f"{owner}@test.vicoa", display_name="o"))
        db.flush()
        db.add(AgentType(id=agent_type, user_id=owner, name="claude"))
        db.add(
            Machine(
                id=machine, user_id=owner, last_heartbeat_at=datetime.now(timezone.utc)
            )
        )
        db.commit()
    made = World(owner, agent_type, machine, uuid4())
    made.starter = made.add(None, AgentStatus.ACTIVE)
    try:
        yield made
    finally:
        with SessionLocal() as db:
            db.query(AgentInstance).filter(AgentInstance.user_id == owner).delete()
            db.query(Machine).filter(Machine.user_id == owner).delete()
            db.query(AgentType).filter(AgentType.user_id == owner).delete()
            db.query(User).filter(User.id == owner).delete()
            db.commit()


@pytest.fixture
def connect(world: World) -> Iterator[Callable[..., Connection]]:
    made: list[Connection] = []

    def _make(scope: str = "session-scoped", watches_started: bool = True):
        conn = Connection(
            connection_id=uuid4().hex,
            user_id=str(world.owner),
            scope=scope,
            rooms=frozenset({f"user:{world.owner}:{scope}"}),
            instance_id=str(world.starter) if scope == "session-scoped" else None,
            watches_started=watches_started,
        )
        connection_manager.register(conn)
        made.append(conn)
        return conn

    yield _make
    for conn in made:
        connection_manager.unregister(conn)


def _drain(conn: Connection) -> list[dict]:
    frames = []
    while not conn.outbox.empty():
        frames.append(conn.outbox.get_nowait())
    return frames


async def test_it_joins_the_open_sessions_it_started(world: World, connect) -> None:
    child = world.add(world.starter, AgentStatus.ACTIVE)
    idle = world.add(world.starter, AgentStatus.AWAITING_INPUT)
    world.add(child, AgentStatus.ACTIVE)
    world.add(world.starter, AgentStatus.COMPLETED)
    world.add(None, AgentStatus.ACTIVE)
    runner, older_runner = connect(), connect(watches_started=False)

    await watchers.watch_started_sessions(runner)
    await watchers.watch_started_sessions(older_runner)

    assert runner.watching == {str(child), str(idle)}
    assert older_runner.watching == set()


async def test_more_than_it_can_watch(world: World, connect, monkeypatch) -> None:
    monkeypatch.setattr(
        "shared.websocket.connection_manager.MAX_WATCHES_PER_CONNECTION", 1
    )
    world.add(world.starter, AgentStatus.ACTIVE)
    newest = world.add(world.starter, AgentStatus.ACTIVE)
    runner = connect()

    await watchers.watch_started_sessions(runner)

    assert runner.watching == {str(newest)}


async def test_revalidation_keeps_the_runner_and_drops_a_dashboard(
    world: World, connect
) -> None:
    child = world.add(world.starter, AgentStatus.ACTIVE)
    gone = world.add(world.starter, AgentStatus.ACTIVE)
    runner, dashboard = connect(), connect("user-scoped")
    for conn in (runner, dashboard):
        connection_manager.watch(conn, str(child))
        connection_manager.watch(conn, str(gone))
    with SessionLocal() as db:
        db.query(AgentInstance).filter(AgentInstance.id == gone).delete()
        db.commit()

        watchers.revalidate_watchers(db, {str(world.owner)})

    assert runner.watching == {str(child)}
    assert dashboard.watching == set()


async def test_the_runner_gets_the_row_unnarrowed(world: World, connect) -> None:
    child = world.add(world.starter, AgentStatus.ACTIVE)
    runner = connect()
    await watchers.watch_started_sessions(runner)
    with SessionLocal() as db:
        row = db.get(AgentInstance, child)
        assert row is not None
        payload = build_instance_update(row)
        connection_manager.broadcast_update(
            str(world.owner), payload, [watcher_room(str(child))]
        )
        refresh_watchers(db, presence)

    update, refreshed = (frame["payload"]["body"] for frame in _drain(runner))

    assert update == payload["body"]
    assert update["instance_metadata"] == {"started_by_session_id": str(world.starter)}
    assert refreshed["live_state"] == "live"
    assert refreshed["instance_metadata"] == update["instance_metadata"]


def test_queries_on_the_migrated_columns(world: World) -> None:
    child = world.add(world.starter, AgentStatus.ACTIVE)
    grandchild = world.add(child, AgentStatus.ACTIVE)
    with SessionLocal() as db:
        starter = db.get(AgentInstance, world.starter)
        assert starter is not None

        assert [item.session.id for item in started_sessions(db, starter)] == [child]
        assert [member.id for member in sessions_below(db, starter)] == [
            child,
            grandchild,
        ]


def test_over_a_real_socket(world: World, monkeypatch) -> None:
    child = world.add(world.starter, AgentStatus.ACTIVE)
    monkeypatch.setattr(
        ws_handler,
        "verify_agent_jwt",
        lambda token: TokenClaims(user_id=world.owner),
    )
    app = FastAPI()
    app.include_router(ws_router)
    with TestClient(app) as client:
        for capabilities, followed in ((["watch-started"], True), (None, False)):
            with client.websocket_connect(
                "/ws", subprotocols=["vicoa-ws", "vicoa-key.header.payload.signature"]
            ) as ws:
                ws.send_json(
                    {
                        "type": "hello",
                        "scope": "session-scoped",
                        "instance_id": str(world.starter),
                        "capabilities": capabilities,
                    }
                )
                server_info = ws.receive_json()
                assert server_info["type"] == "server_info"
                assert server_info["body"].get("has_started_sessions") is (
                    True if followed else None
                )
                assert (
                    connection_manager.is_followed_by_starter(
                        str(world.starter), str(child)
                    )
                    is followed
                )
