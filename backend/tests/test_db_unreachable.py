"""A database the server can't reach gets a quiet 503, not a 500 per request.

Both apps answered 503 only for a connection that dropped mid-way
(`is_db_disconnect`). A connect that was refused or timed out re-raised into a
500, and the ASGI server logged the whole chained traceback (about 40 KB) for
every request while the database stayed down. Now both apps answer 503 with
Retry-After (and `/ws` closes with 1013), and `unreachable_log` writes one
error record per outage, then at most one warning a minute with a count.

The refused and timed-out connects are real: a SQLAlchemy engine pointed at a
port nothing listens on, and at a socket that accepts and never answers. The
other errors come from an engine whose connect raises psycopg2's error, which
SQLAlchemy wraps exactly as it wraps a real one.

An unreachable database says Retry-After 5 and a dropped connection 1: the SDK
client's urllib3 sleeps that long between retries on a 503
(`UNREACHABLE_RETRY_AFTER_SECONDS`).

`servers.app` needs JWT keys at import, so the agent-facing server is driven
through its handler module and its real router (`servers/db_disconnect.py`
explains); `backend.main`'s app is used as it is.
"""

from __future__ import annotations

import logging
import socket
from collections.abc import Callable, Iterator
from types import SimpleNamespace
from uuid import uuid4

import psycopg2
import pytest
from fastapi import FastAPI, WebSocket
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import OperationalError as SAOperationalError
from sqlalchemy.orm import Session, sessionmaker
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import backend.main as backend_main
import servers.db_disconnect as servers_db_disconnect
from backend.auth.dependencies import get_current_user
from servers.api.auth import get_current_user_id
from servers.api.routers import agent_router
from servers.db_disconnect import on_db_disconnect
from shared.database.errors import (
    UnreachableLog,
    is_db_disconnect,
    is_db_unreachable,
)
from shared.database.session import get_db


# --- engines -----------------------------------------------------------------


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def refused_engine() -> Iterator[Engine]:
    engine = create_engine(
        f"postgresql://u:p@127.0.0.1:{_free_port()}/db",
        connect_args={"connect_timeout": 2},
    )
    yield engine
    engine.dispose()


@pytest.fixture
def hanging_engine() -> Iterator[Engine]:
    """A port that accepts the connection and never answers (a paused
    database behind a proxy), so libpq's `connect_timeout` runs out."""
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(16)
    port = listener.getsockname()[1]
    engine = create_engine(
        f"postgresql://u:p@127.0.0.1:{port}/db", connect_args={"connect_timeout": 1}
    )
    yield engine
    engine.dispose()
    listener.close()


def _engine_failing_with(message: str) -> Engine:
    def connect() -> psycopg2.extensions.connection:
        raise psycopg2.OperationalError(message)

    return create_engine("postgresql://", creator=connect)


DISCONNECT = "server closed the connection unexpectedly"
BAD_PASSWORD = 'FATAL:  password authentication failed for user "vicoa"'
NO_DATABASE = 'FATAL:  database "vicoa" does not exist'


def _get_db_on(engine: Engine) -> Callable[[], Iterator[Session]]:
    factory = sessionmaker(bind=engine)

    def override() -> Iterator[Session]:
        db = factory()
        try:
            yield db
        finally:
            db.close()

    return override


# --- clients for the two apps ------------------------------------------------


class _FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> _FakeClock:
    return _FakeClock()


@pytest.fixture
def outage_log(monkeypatch: pytest.MonkeyPatch, clock: _FakeClock) -> logging.Logger:
    """A fresh `unreachable_log` on a fake clock for both apps' handlers."""
    logger = logging.getLogger("test_db_unreachable")
    fresh = UnreachableLog(logger, clock=clock)
    monkeypatch.setattr(backend_main, "unreachable_log", fresh)
    monkeypatch.setattr(servers_db_disconnect, "unreachable_log", fresh)
    return logger


AppClient = Callable[[Engine], TestClient]


@pytest.fixture
def backend_client(outage_log: logging.Logger) -> Iterator[AppClient]:
    """`backend.main`'s own app, its dashboard route `GET /machines`."""
    app = backend_main.app

    def make(engine: Engine) -> TestClient:
        app.dependency_overrides[get_db] = _get_db_on(engine)
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=uuid4())
        # No `with`: the lifespan (listener hub, hooks) stays off.
        return TestClient(app, raise_server_exceptions=False)

    yield make
    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides.pop(get_current_user, None)


@pytest.fixture
def servers_client(outage_log: logging.Logger) -> AppClient:
    """The agent-facing server's handler on an app with its real agent router."""

    def make(engine: Engine) -> TestClient:
        app = FastAPI()
        app.include_router(agent_router, prefix="/api/v1")
        app.exception_handler(SAOperationalError)(on_db_disconnect)
        app.dependency_overrides[get_db] = _get_db_on(engine)
        app.dependency_overrides[get_current_user_id] = lambda: str(uuid4())

        @app.websocket("/ws")
        async def ws(websocket: WebSocket) -> None:
            # What the real `/ws` does before `accept()`: a database lookup
            # (the ownership check) that escapes to the app's handler.
            with Session(engine) as db:
                db.execute(text("SELECT 1"))

        return TestClient(app, raise_server_exceptions=False)

    return make


BACKEND_REQUEST = ("GET", "/api/v1/machines")
SERVERS_REQUEST = ("POST", f"/api/v1/machines/{uuid4()}/heartbeat")


@pytest.fixture(params=["backend", "servers"])
def app_request(
    request: pytest.FixtureRequest,
    backend_client: AppClient,
    servers_client: AppClient,
) -> tuple[AppClient, tuple[str, str]]:
    if request.param == "backend":
        return backend_client, BACKEND_REQUEST
    return servers_client, SERVERS_REQUEST


def _send(client: TestClient, request: tuple[str, str]):
    method, path = request
    return client.request(method, path, json={"metadata": {}})


def _assert_quiet_503(response, retry_after: str = "5") -> None:
    assert response.status_code == 503
    assert response.headers["Retry-After"] == retry_after
    assert response.json() == {
        "detail": "Service temporarily unavailable. Please try again."
    }


# --- the classification ------------------------------------------------------


def test_refused_timeout_and_not_accepting_are_unreachable_and_nothing_else() -> None:
    unreachable = [
        'connection to server at "127.0.0.1", port 5432 failed: Connection refused\n'
        "\tIs the server running on that host and accepting TCP/IP connections?",
        'connection to server on socket "/tmp/.s.PGSQL.5432" failed: No such file or '
        "directory\n\tIs the server running locally and accepting connections on "
        "that socket?",
        'connection to server at "127.0.0.1", port 5432 failed: timeout expired',
        'connection to server at "db", port 5432 failed: FATAL:  the database system '
        "is starting up",
        "FATAL:  the database system is shutting down",
        "FATAL:  the database system is in recovery mode",
        "FATAL:  the database system is not yet accepting connections",
        "FATAL:  the database system is not accepting connections",
    ]
    configuration = [BAD_PASSWORD, NO_DATABASE, 'FATAL:  role "x" does not exist']

    for message in unreachable:
        exc = SAOperationalError("SELECT 1", {}, psycopg2.OperationalError(message))
        assert is_db_unreachable(exc), message
        assert not is_db_disconnect(exc), message
    for message in configuration + [DISCONNECT]:
        exc = SAOperationalError("SELECT 1", {}, psycopg2.OperationalError(message))
        assert not is_db_unreachable(exc), message
    assert not is_db_unreachable(ValueError("connection refused"))


# --- Done when 1 to 3: the answer on each app --------------------------------


def test_a_refused_connect_gets_503_with_retry_after(
    app_request: tuple[AppClient, tuple[str, str]], refused_engine: Engine
) -> None:
    """Pre-fix: 500."""
    make, request = app_request

    _assert_quiet_503(_send(make(refused_engine), request))


def test_a_connect_timeout_gets_503_with_retry_after(
    app_request: tuple[AppClient, tuple[str, str]], hanging_engine: Engine
) -> None:
    """Pre-fix: 500 ("timeout expired")."""
    make, request = app_request

    _assert_quiet_503(_send(make(hanging_engine), request))


def test_a_mid_connection_disconnect_still_gets_503(
    app_request: tuple[AppClient, tuple[str, str]],
) -> None:
    make, request = app_request

    _assert_quiet_503(
        _send(make(_engine_failing_with(DISCONNECT)), request), retry_after="1"
    )


@pytest.mark.parametrize("message", [BAD_PASSWORD, NO_DATABASE])
def test_configuration_errors_still_get_500(
    app_request: tuple[AppClient, tuple[str, str]], message: str
) -> None:
    make, request = app_request

    assert _send(make(_engine_failing_with(message)), request).status_code == 500


# --- Done when 4: the socket --------------------------------------------------


def test_ws_closes_with_1013_when_the_connect_is_refused(
    servers_client: AppClient, refused_engine: Engine
) -> None:
    """Pre-fix: the handler re-raised and the handshake failed as an error."""
    client = servers_client(refused_engine)

    with pytest.raises(WebSocketDisconnect) as excinfo:
        with client.websocket_connect("/ws"):
            pass

    assert excinfo.value.code == 1013


# --- Done when 6: the get-messages path ---------------------------------------


def test_get_messages_answers_503_when_the_connect_is_refused(
    servers_client: AppClient, refused_engine: Engine
) -> None:
    """Pre-fix: the route caught the error itself and answered 500 with the
    driver's message (host and port) in the body."""
    response = servers_client(refused_engine).get(
        "/api/v1/messages/pending", params={"agent_instance_id": str(uuid4())}
    )

    _assert_quiet_503(response)
    assert "127.0.0.1" not in response.text


# --- Done when 5: the logging -------------------------------------------------


def _records(caplog: pytest.LogCaptureFixture, logger: logging.Logger):
    return [r for r in caplog.records if r.name == logger.name]


def test_an_outage_logs_once_then_a_count_a_minute_then_once_again(
    app_request: tuple[AppClient, tuple[str, str]],
    refused_engine: Engine,
    clock: _FakeClock,
    outage_log: logging.Logger,
    caplog: pytest.LogCaptureFixture,
) -> None:
    make, request = app_request
    client = make(refused_engine)
    caplog.set_level(logging.DEBUG, logger=outage_log.name)

    # 100 refused requests within the first minute: one error record.
    for i in range(100):
        clock.now = i * 0.5
        assert _send(client, request).status_code == 503
    first_minute = _records(caplog, outage_log)
    assert [r.levelno for r in first_minute] == [logging.ERROR]
    assert "Database unreachable" in first_minute[0].getMessage()

    # 100 more over the next three minutes: at most one warning a minute, each
    # with the number of requests answered 503 since the record before it.
    caplog.clear()
    for i in range(100):
        clock.now = 60 + i * 1.8
        assert _send(client, request).status_code == 503
    later = _records(caplog, outage_log)
    assert [r.levelno for r in later] == [logging.WARNING] * 3
    # At 60 s: the 99 unlogged in the first minute plus this one. Then at
    # 121.2 s and 182.4 s, 34 each; the 31 after that wait for the next record.
    assert [r.args[0] for r in later] == [100, 34, 34]

    # After a quiet spell of five minutes the next failure opens a new outage.
    caplog.clear()
    clock.now = 60 + 99 * 1.8 + 300
    assert _send(client, request).status_code == 503
    assert [r.levelno for r in _records(caplog, outage_log)] == [logging.ERROR]
