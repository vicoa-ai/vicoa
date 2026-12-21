"""A frame the socket can't send must not end a client's live updates.

Starlette's TestClient never encodes a text frame, so the tests about what
reaches a client run a real uvicorn server and WebSocket client.
"""

import asyncio
import copy
import json
import logging
import socket
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import uvicorn
from fastapi import FastAPI
from starlette.websockets import WebSocket
from websockets.sync.client import ClientConnection, connect
from websockets.sync.connection import Connection as WsConnection
from websockets.typing import Subprotocol

from shared.websocket.connection_manager import Connection, connection_manager
from shared.websocket.rpc import rpc_router
from servers.api import ws_handler
from servers.api.ws_handler import ws_router
from vicoa.local_server.app import create_local_app
from vicoa.local_server.store import LocalStore
from vicoa.terminal.service import TerminalService

LONE_HALF = "\udc80"
REPLACED = "\ufffd"
EMOJI = "\U0001f600"
NONCE = "fedcba9876543210fedcba9876543210"


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _wait_until(predicate: Callable[[], bool], timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while not predicate():
        assert time.monotonic() < deadline, "condition never held"
        time.sleep(0.02)


@contextmanager
def _serving(app: FastAPI) -> Iterator[int]:
    port = _free_port()
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        _wait_until(lambda: server.started or not thread.is_alive(), timeout=10)
        assert server.started, "uvicorn never started"
        yield port
    finally:
        server.should_exit = True
        thread.join(timeout=10)


def _next_non_ping_frame(ws: WsConnection, timeout: float = 3.0) -> dict:
    deadline = time.monotonic() + timeout
    while True:
        remaining = max(deadline - time.monotonic(), 0.01)
        frame = json.loads(ws.recv(timeout=remaining))
        if frame.get("type") != "ping":
            return frame
        ws.send(json.dumps({"type": "pong"}))


def _connect(port: int, credential: str, hello: dict) -> ClientConnection:
    ws = connect(
        f"ws://127.0.0.1:{port}/ws",
        subprotocols=[Subprotocol("vicoa-ws"), Subprotocol(credential)],
        open_timeout=5,
    )
    ws.send(json.dumps({"type": "hello", **hello}))
    assert _next_non_ping_frame(ws)["type"] == "server_info"
    return ws


def _serialize_warnings(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [
        record.getMessage()
        for record in caplog.records
        if record.levelno >= logging.WARNING and "serialize" in record.getMessage()
    ]


# ----------------------------------------------------------------------
# Cloud server
# ----------------------------------------------------------------------
@dataclass
class _Cloud:
    port: int
    user_id: str
    loop: asyncio.AbstractEventLoop

    def user(self) -> ClientConnection:
        return _connect(self.port, "vicoa-supabase.t", {"scope": "user-scoped"})

    def broadcast(self, frame: dict) -> None:
        room = f"user:{self.user_id}:user-scoped"
        self.loop.call_soon_threadsafe(
            connection_manager.broadcast_frame, [room], frame
        )


@pytest.fixture(autouse=True)
def _fake_session_stays_good(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "servers.api.ws_handler.user_session_ended", AsyncMock(return_value=False)
    )


@pytest.fixture
def cloud(monkeypatch: pytest.MonkeyPatch) -> Iterator[_Cloud]:
    user_id = str(uuid4())
    monkeypatch.setattr(ws_handler, "verify_ws_credentials", lambda creds: user_id)
    monkeypatch.setattr(
        ws_handler, "_check_ownership_blocking", lambda resolved, uid: (True, True)
    )
    loops: list[asyncio.AbstractEventLoop] = []

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        loops.append(asyncio.get_running_loop())
        yield

    app = FastAPI(lifespan=lifespan)
    app.include_router(ws_router)
    with _serving(app) as port:
        yield _Cloud(port=port, user_id=user_id, loop=loops[0])


def test_cloud_daemon_answer_with_a_lone_half_reaches_the_caller_then_the_next(
    cloud: _Cloud,
) -> None:
    machine_id = str(uuid4())
    daemon = _connect(
        cloud.port,
        "vicoa-key.t",
        {"scope": "machine-scoped", "machine_id": machine_id},
    )
    caller = cloud.user()
    with daemon, caller:
        daemon.send(json.dumps({"type": "rpc-register", "method": "list-files"}))
        _wait_until(
            lambda: rpc_router.handler(cloud.user_id, machine_id, "list-files")
            is not None
        )
        for request_id, sent, received in (
            ("r1", f"a{LONE_HALF}b", f"a{REPLACED}b"),
            ("r2", EMOJI, EMOJI),
        ):
            caller.send(
                json.dumps(
                    {
                        "type": "rpc-call",
                        "request_id": request_id,
                        "machine_id": machine_id,
                        "method": "list-files",
                        "params": {},
                    }
                )
            )
            request = _next_non_ping_frame(daemon)
            assert request["type"] == "rpc-request"
            # json.dumps escapes the half as \uXXXX, so this frame is valid UTF-8,
            # as a real daemon's is.
            daemon.send(
                json.dumps(
                    {
                        "type": "rpc-response",
                        "corr_id": request["corr_id"],
                        "result": {"entries": [{"name": sent}]},
                    }
                )
            )
            assert _next_non_ping_frame(caller) == {
                "type": "rpc-result",
                "request_id": request_id,
                "result": {"entries": [{"name": received}]},
            }


def test_cloud_broadcast_with_a_lone_half_reaches_every_client_unchanged_in_place(
    cloud: _Cloud,
) -> None:
    first, second = cloud.user(), cloud.user()
    frame = {"type": "update", "payload": {"title": f"x{LONE_HALF}", "nul": "a\x00b"}}
    before = copy.deepcopy(frame)
    with first, second:
        cloud.broadcast(frame)
        cloud.broadcast({"type": "update", "payload": {"title": "next"}})
        for client in (first, second):
            assert _next_non_ping_frame(client)["payload"] == {
                "title": f"x{REPLACED}",
                "nul": "a\x00b",
            }
            assert _next_non_ping_frame(client)["payload"] == {"title": "next"}
    assert frame == before


def test_cloud_drops_a_frame_json_cannot_serialize_and_sends_the_next(
    cloud: _Cloud, caplog: pytest.LogCaptureFixture
) -> None:
    client = cloud.user()
    with client, caplog.at_level(logging.WARNING):
        cloud.broadcast({"type": "update", "payload": {"at": object()}})
        cloud.broadcast({"type": "update", "payload": {"title": "next"}})
        assert _next_non_ping_frame(client)["payload"] == {"title": "next"}
    assert len(_serialize_warnings(caplog)) == 1


# ----------------------------------------------------------------------
# Desktop local server
# ----------------------------------------------------------------------
class _ScriptedDaemon:
    machine_id: str | None = None

    def __init__(self, answers: list[Any]) -> None:
        self._answers = answers

    def _handle_rpc_request(self, frame: dict) -> Any:
        return self._answers.pop(0)

    def _supported_rpc_methods(self) -> list[str]:
        return ["list-files"]

    def _detect_available_agents(self) -> dict[str, bool]:
        return {}

    def _capabilities(self) -> list[str]:
        return []


@contextmanager
def _local_app(tmp_path: Path, answers: list[Any]) -> Iterator[FastAPI]:
    store = LocalStore(tmp_path / "store.db")
    terminal = TerminalService()
    try:
        yield create_local_app(
            daemon=_ScriptedDaemon(answers),
            store=store,
            nonce=NONCE,
            allowed_origin="http://localhost:3000",
            local_only=True,
            terminal=terminal,
        )
    finally:
        terminal.shutdown()
        store.close()


def _local_rpc(ws: WsConnection, request_id: str) -> dict:
    ws.send(
        json.dumps(
            {
                "type": "rpc-call",
                "request_id": request_id,
                "machine_id": "local",
                "method": "list-files",
                "params": {"cwd": "/tmp", "path": ""},
            }
        )
    )
    return _next_non_ping_frame(ws)


def test_local_answer_with_a_lone_half_reaches_the_client_then_the_next(
    tmp_path: Path,
) -> None:
    answers: list[Any] = [
        {"entries": [{"name": f"a{LONE_HALF}b"}]},
        {"entries": [{"name": EMOJI}]},
    ]
    with _local_app(tmp_path, answers) as app, _serving(app) as port:
        with _connect(port, f"vicoa-local.{NONCE}", {"scope": "user-scoped"}) as client:
            assert _local_rpc(client, "r1")["result"] == {
                "entries": [{"name": f"a{REPLACED}b"}]
            }
            assert _local_rpc(client, "r2")["result"] == {"entries": [{"name": EMOJI}]}


def test_local_drops_a_frame_json_cannot_serialize_and_sends_the_next(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    answers: list[Any] = [{"at": object()}, {"entries": []}]
    with _local_app(tmp_path, answers) as app, _serving(app) as port:
        with (
            _connect(port, f"vicoa-local.{NONCE}", {"scope": "user-scoped"}) as client,
            caplog.at_level(logging.WARNING),
        ):
            client.send(
                json.dumps(
                    {
                        "type": "rpc-call",
                        "request_id": "r1",
                        "machine_id": "local",
                        "method": "list-files",
                        "params": {"cwd": "/tmp", "path": ""},
                    }
                )
            )
            assert _local_rpc(client, "r2") == {
                "type": "rpc-result",
                "request_id": "r2",
                "result": {"entries": []},
            }
    assert len(_serialize_warnings(caplog)) == 1


# ----------------------------------------------------------------------
# Lost socket
# ----------------------------------------------------------------------
class _LostSocket:
    """The ASGI side of a connection lost after `frames_before_loss` frames.

    Later sends raise OSError, as uvicorn's do once the peer is gone; `receive`
    blocks until `release()`, so the receive loop can't end the connection first.
    """

    def __init__(self, inbound: list[dict], frames_before_loss: int = 0) -> None:
        self._inbound = [{"type": "websocket.connect"}, *inbound]
        self._frames_before_loss = frames_before_loss
        self._released = asyncio.Event()
        self.sent: list[dict] = []

    async def receive(self) -> dict:
        if self._inbound:
            return self._inbound.pop(0)
        await self._released.wait()
        return {"type": "websocket.disconnect", "code": 1006}

    async def send(self, message: dict) -> None:
        self.sent.append(message)
        if (
            message["type"] == "websocket.send"
            and len(self.frames()) > self._frames_before_loss
        ):
            raise OSError("connection lost")

    def frames(self) -> list[dict]:
        return [m for m in self.sent if m["type"] == "websocket.send"]

    def release(self) -> None:
        self._released.set()


def _running_drains() -> list[asyncio.Task]:
    return [
        task
        for task in asyncio.all_tasks()
        if getattr(task.get_coro(), "__qualname__", "").endswith("drain_outbox")
    ]


def _sender_warnings(caplog: pytest.LogCaptureFixture) -> list[str]:
    """Leaves out asyncio's "Task exception was never retrieved" for the ended
    sender: it is logged whenever the task is collected."""
    return [
        record.getMessage()
        for record in caplog.records
        if record.levelno >= logging.WARNING and record.name != "asyncio"
    ]


async def _until(predicate: Callable[[], bool], timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while not predicate():
        assert time.monotonic() < deadline, "condition never held"
        await asyncio.sleep(0.01)


async def test_cloud_sender_ends_once_the_socket_is_gone(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lost = _LostSocket([])
    websocket = WebSocket(
        {"type": "websocket", "path": "/ws", "headers": []}, lost.receive, lost.send
    )
    await websocket.accept()
    conn = Connection(
        connection_id="c1", user_id="u1", scope="user-scoped", rooms=frozenset()
    )
    for n in range(3):
        conn.enqueue({"type": "update", "n": n})

    with caplog.at_level(logging.INFO):
        serving = asyncio.create_task(ws_handler._serve_connection(websocket, conn))
        await _until(lambda: bool(lost.frames()))
        await asyncio.sleep(0.1)
        assert _running_drains() == []
        assert len(lost.frames()) == 1
        assert conn.outbox.qsize() == 2
        lost.release()
        await asyncio.wait_for(serving, timeout=2)
    assert _sender_warnings(caplog) == []


async def test_local_sender_ends_once_the_socket_is_gone(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    lost = _LostSocket(
        [
            {"type": "websocket.receive", "text": json.dumps(message)}
            for message in (
                {"type": "hello", "scope": "user-scoped"},
                {"type": "ping"},
                {"type": "ping"},
                {"type": "ping"},
            )
        ],
        frames_before_loss=1,
    )
    scope = {
        "type": "websocket",
        "asgi": {"version": "3.0"},
        "path": "/ws",
        "raw_path": b"/ws",
        "root_path": "",
        "query_string": b"",
        "headers": [(b"host", b"127.0.0.1")],
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 8000),
        "subprotocols": ["vicoa-ws", f"vicoa-local.{NONCE}"],
    }
    with _local_app(tmp_path, []) as app, caplog.at_level(logging.INFO):
        serving = asyncio.create_task(app(scope, lost.receive, lost.send))
        await _until(lambda: len(lost.frames()) == 2)
        await asyncio.sleep(0.1)
        assert _running_drains() == []
        assert [json.loads(m["text"])["type"] for m in lost.frames()] == [
            "server_info",
            "pong",
        ]
        lost.release()
        await asyncio.wait_for(serving, timeout=2)
    assert _sender_warnings(caplog) == []
