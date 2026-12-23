"""The pty host keeps terminals running across daemon restarts.

These start real host processes (``python -m vicoa.terminal.host``) in a short
private directory under /tmp: pytest's tmp_path is too long for a unix socket
on macOS.
"""

from __future__ import annotations

import base64
import os
import shutil
import signal
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Iterator

import pytest
from starlette.testclient import TestClient

from vicoa.local_server.app import create_local_app
from vicoa.local_server.store import LocalStore
from vicoa.terminal import host_client
from vicoa.terminal.host import PtyHost
from vicoa.terminal.host_client import HostedTerminalService
from vicoa.terminal.host_protocol import (
    ORDERED_OPS,
    HostPaths,
    LineReader,
    default_host_paths,
    encode,
    ensure_private_dir,
)
from vicoa.terminal.rpc import PTY_ORDERED_METHODS

pytestmark = pytest.mark.skipif(
    sys.platform.startswith("win"), reason="PTY sessions are Unix-only"
)


class _Collector:
    def __init__(self) -> None:
        self.output = bytearray()
        self.chunks: list[tuple[int, bytes]] = []
        self.exits: list[tuple[str, int | None]] = []
        self._lock = threading.Lock()

    def on_output(self, pty_id: str, data: bytes, offset: int) -> None:
        with self._lock:
            self.output.extend(data)
            self.chunks.append((offset, data))

    def on_exit(self, pty_id: str, exit_code: int | None) -> None:
        with self._lock:
            self.exits.append((pty_id, exit_code))

    def wait_for(self, needle: bytes, timeout: float = 10.0) -> bool:
        return _wait(lambda: needle in self.output, timeout)

    def wait_for_exit(self, pty_id: str, timeout: float = 10.0) -> bool:
        return _wait(lambda: any(p == pty_id for p, _ in self.exits), timeout)


def _wait(predicate: Any, timeout: float) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False


def _request(paths: HostPaths, op: str, **params: Any) -> dict[str, Any] | None:
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        sock.connect(os.fspath(paths.socket))
    except (FileNotFoundError, ConnectionRefusedError):
        sock.close()
        return None
    try:
        sock.sendall(encode({"id": 1, "op": op, **params}))
        reader = LineReader()
        sock.settimeout(10)
        while True:
            chunk = sock.recv(65536)
            if not chunk:
                return None
            for message in reader.feed(chunk):
                if message.get("id") == 1:
                    return message
    except OSError:
        return None  # the host exited between our connect and its reply
    finally:
        sock.close()


@pytest.fixture
def paths() -> Iterator[HostPaths]:
    directory = Path(tempfile.mkdtemp(prefix="vph-", dir="/tmp"))
    host_paths = HostPaths(directory)
    yield host_paths
    _request(host_paths, "shutdown")
    _wait(lambda: _request(host_paths, "hello") is None, 5)
    shutil.rmtree(directory, ignore_errors=True)


def _sh(script: str) -> list[str]:
    return ["/bin/sh", "-c", script]


def test_ptys_outlive_the_daemon_that_started_them(
    paths: HostPaths, tmp_path: Path
) -> None:
    before = _Collector()
    first = HostedTerminalService(
        paths=paths, on_output=before.on_output, on_exit=before.on_exit
    )
    pty_id = first.spawn(
        cwd=str(tmp_path), cols=80, rows=24, command=_sh("echo ready-marker; exec cat")
    )
    assert before.wait_for(b"ready-marker")
    first.shutdown()

    after = _Collector()
    second = HostedTerminalService(
        paths=paths, on_output=after.on_output, on_exit=after.on_exit
    )
    try:
        assert [info.pty_id for info in second.list_ptys()] == [pty_id]
        snapshot = second.attach(pty_id)
        assert b"ready-marker" in snapshot.data
        assert second.following([pty_id]) == [pty_id]
        second.write(pty_id, b"typed-after-restart\n")
        assert after.wait_for(b"typed-after-restart")
        assert all(offset >= snapshot.offset for offset, _ in after.chunks)

        second.kill_all()
        assert after.wait_for_exit(pty_id)
        assert second.list_ptys() == []
    finally:
        second.shutdown()


def test_a_restarted_daemon_resumes_a_pty_from_where_its_client_left_off(
    paths: HostPaths, tmp_path: Path
) -> None:
    before = _Collector()
    first = HostedTerminalService(
        paths=paths, on_output=before.on_output, on_exit=before.on_exit
    )
    pty_id = first.spawn(
        cwd=str(tmp_path), cols=80, rows=24, command=_sh("echo one; exec cat")
    )
    assert before.wait_for(b"one")
    shown = len(before.output)
    first.shutdown()

    after = _Collector()
    second = HostedTerminalService(
        paths=paths, on_output=after.on_output, on_exit=after.on_exit
    )
    try:
        assert second.following([pty_id]) == []
        # Printed while no daemon was there to pass it on.
        assert _request(paths, "write", pty_id=pty_id, data="dHdvCg==") is not None
        assert _wait(
            lambda: second.attach(pty_id, since=shown).data.count(b"two") == 2, 5
        )
        assert second.following([pty_id]) == [pty_id]
        resumed = second.attach(pty_id, since=shown)
        assert resumed.start == shown
        assert b"one" not in resumed.data
        second.write(pty_id, b"three\n")
        assert after.wait_for(b"three")
    finally:
        second.kill_all()
        second.shutdown()


def test_a_dropped_connection_follows_again_without_a_gap(
    paths: HostPaths, tmp_path: Path
) -> None:
    collector = _Collector()
    service = HostedTerminalService(
        paths=paths, on_output=collector.on_output, on_exit=collector.on_exit
    )
    try:
        pty_id = service.spawn(
            cwd=str(tmp_path), cols=80, rows=24, command=_sh("echo start; exec cat")
        )
        assert collector.wait_for(b"start")
        connection = service._connection
        assert connection is not None
        # What the host does to a client that stopped reading.
        connection._sock.shutdown(socket.SHUT_RDWR)
        assert _request(paths, "write", pty_id=pty_id, data="Z2FwCg==") is not None
        assert collector.wait_for(b"gap")
        assert service.following([pty_id]) == [pty_id]
        end = 0
        for offset, data in collector.chunks:
            assert offset == end
            end += len(data)
    finally:
        service.kill_all()
        service.shutdown()


def test_the_first_output_reaches_the_spawning_client(
    paths: HostPaths, tmp_path: Path
) -> None:
    collector = _Collector()
    service = HostedTerminalService(
        paths=paths, on_output=collector.on_output, on_exit=collector.on_exit
    )
    try:
        pty_id = service.spawn(
            cwd=str(tmp_path), cols=80, rows=24, command=_sh("echo instant-output")
        )
        assert collector.wait_for(b"instant-output")
        assert collector.wait_for_exit(pty_id)
        assert collector.chunks[0][0] == 0
    finally:
        service.shutdown()


def test_output_the_snapshot_held_is_not_passed_on_twice(paths: HostPaths) -> None:
    collector = _Collector()
    service = HostedTerminalService(
        paths=paths, on_output=collector.on_output, on_exit=collector.on_exit
    )
    service._offsets["p"] = 10  # attached; the snapshot ended at byte 10
    data = base64.b64encode(b"seen--NEWBYTES").decode("ascii")
    service._handle_event({"event": "output", "pty_id": "p", "data": data, "offset": 4})
    service._handle_event({"event": "output", "pty_id": "p", "data": data, "offset": 4})
    assert collector.chunks == [(10, b"NEWBYTES")]


def test_a_dead_host_ends_the_terminals_it_held(
    paths: HostPaths, tmp_path: Path
) -> None:
    collector = _Collector()
    service = HostedTerminalService(
        paths=paths, on_output=collector.on_output, on_exit=collector.on_exit
    )
    try:
        pty_id = service.spawn(
            cwd=str(tmp_path), cols=80, rows=24, command=_sh("echo up; exec cat")
        )
        assert collector.wait_for(b"up")
        hello = _request(paths, "hello")
        assert hello is not None
        os.kill(int(hello["pid"]), signal.SIGKILL)
        assert collector.wait_for_exit(pty_id)
    finally:
        service.shutdown()


def test_an_idle_host_from_another_build_is_replaced(
    paths: HostPaths, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = HostedTerminalService(paths=paths)
    pty_id = first.spawn(cwd=str(tmp_path), cols=80, rows=24, command=_sh("exec cat"))
    first.kill(pty_id)
    _wait(lambda: first.list_ptys() == [], 5)
    old = _request(paths, "hello")
    assert old is not None
    first.shutdown()

    monkeypatch.setattr(host_client, "build_id", lambda: "another-build")
    second = HostedTerminalService(paths=paths)
    try:
        second.spawn(cwd=str(tmp_path), cols=80, rows=24, command=_sh("exec cat"))
        new = _request(paths, "hello")
        assert new is not None and new["pid"] != old["pid"]
    finally:
        second.kill_all()
        second.shutdown()


def test_a_host_exiting_as_we_connect_is_replaced(
    paths: HostPaths, tmp_path: Path
) -> None:
    # An exiting host still accepts on its socket but answers nothing.
    ensure_private_dir(paths.directory)
    exiting = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    exiting.bind(os.fspath(paths.socket))
    exiting.listen()
    exiting.settimeout(0.05)
    stop = threading.Event()

    def hang_up() -> None:
        while not stop.is_set():
            try:
                conn, _ = exiting.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            conn.close()

    thread = threading.Thread(target=hang_up, daemon=True)
    thread.start()
    collector = _Collector()
    service = HostedTerminalService(
        paths=paths, on_output=collector.on_output, on_exit=collector.on_exit
    )
    try:
        pty_id = service.spawn(
            cwd=str(tmp_path), cols=80, rows=24, command=_sh("echo up; exec cat")
        )
        assert collector.wait_for(b"up")
        listed = _request(paths, "list")
        assert listed is not None
        assert [pty["pty_id"] for pty in listed["ptys"]] == [pty_id]
    finally:
        stop.set()
        exiting.close()
        thread.join(1)
        service.shutdown()


def test_falls_back_to_in_process_ptys_when_the_host_cannot_start(
    paths: HostPaths, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(host_client, "host_command", lambda _paths: ["/usr/bin/false"])
    monkeypatch.setattr(host_client, "_LAUNCH_TIMEOUT_SECONDS", 0.5)
    collector = _Collector()
    service = HostedTerminalService(
        paths=paths, on_output=collector.on_output, on_exit=collector.on_exit
    )
    pty_id = service.spawn(
        cwd=str(tmp_path), cols=80, rows=24, command=_sh("echo fallback; exec cat")
    )
    assert collector.wait_for(b"fallback")
    assert b"fallback" in service.attach(pty_id).data
    service.shutdown()
    assert collector.wait_for_exit(pty_id)


def test_attach_without_a_host_is_an_unknown_pty(paths: HostPaths) -> None:
    service = HostedTerminalService(paths=paths)
    with pytest.raises(KeyError):
        service.attach("missing")
    assert service.list_ptys() == []
    assert service.renew_leases(["missing"]) == []


def _serve_in_thread(host: PtyHost) -> threading.Thread:
    thread = threading.Thread(target=host.serve, daemon=True)
    thread.start()
    return thread


def test_the_host_exits_once_it_has_no_terminals(paths: HostPaths) -> None:
    thread = _serve_in_thread(PtyHost(paths, idle_exit_seconds=0.3))
    thread.join(timeout=5)
    assert not thread.is_alive()
    assert not paths.socket.exists()


def test_a_host_no_client_returns_to_ends_its_terminals(
    paths: HostPaths, tmp_path: Path
) -> None:
    thread = _serve_in_thread(
        PtyHost(paths, idle_exit_seconds=60, orphan_exit_seconds=0.3)
    )
    assert _wait(lambda: _request(paths, "hello") is not None, 5)
    service = HostedTerminalService(paths=paths, launch=False)
    service.spawn(cwd=str(tmp_path), cols=80, rows=24, command=_sh("exec cat"))
    service.shutdown()
    thread.join(timeout=10)
    assert not thread.is_alive()


def test_a_second_host_leaves_the_running_one_alone(paths: HostPaths) -> None:
    first = PtyHost(paths, idle_exit_seconds=5)
    thread = _serve_in_thread(first)
    assert _wait(lambda: _request(paths, "hello") is not None, 5)
    try:
        assert PtyHost(paths).serve() == 0
        assert _request(paths, "hello") is not None
    finally:
        first.stop()
        thread.join(timeout=5)


# ----------------------------------------------------------------------
# Through the local server, as the desktop renderer sees it
# ----------------------------------------------------------------------
NONCE = "0123456789abcdef0123456789abcdef"
ORIGIN = "http://localhost:3000"


class _Daemon:
    machine_id: str | None = None

    def _handle_rpc_request(self, frame: dict) -> dict:
        return {"error": f"unknown RPC method: {frame.get('method')}"}

    def _supported_rpc_methods(self) -> list[str]:
        return []

    def _detect_available_agents(self) -> dict[str, bool]:
        return {}

    def _capabilities(self) -> list[str]:
        return []

    def kill_remote_terminals(self) -> None:
        pass


class _Renderer:
    def __init__(self, ws: Any) -> None:
        self.ws = ws
        self.output = bytearray()
        self.shown_through = 0
        self.exited: list[str] = []
        ws.send_json({"type": "hello", "scope": "user-scoped"})
        assert ws.receive_json()["type"] == "server_info"

    def rpc(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        self.ws.send_json(
            {
                "type": "rpc-call",
                "request_id": method,
                "machine_id": "local",
                "method": method,
                "params": params,
            }
        )
        for _ in range(500):
            frame = self.ws.receive_json()
            if frame.get("type") == "rpc-result" and frame.get("request_id") == method:
                return frame["result"]
            self._take(frame)
        raise AssertionError(f"no reply to {method}")

    def show(self, data: bytes, offset: int) -> None:
        if offset + len(data) <= self.shown_through:
            return
        self.output.extend(data[max(0, self.shown_through - offset) :])
        self.shown_through = offset + len(data)

    def read_until(self, needle: bytes) -> None:
        for _ in range(500):
            if needle in self.output:
                return
            self._take(self.ws.receive_json())
        raise AssertionError(f"never saw {needle!r}")

    def wait_for_exit(self, pty_id: str) -> None:
        for _ in range(500):
            if pty_id in self.exited:
                return
            self._take(self.ws.receive_json())
        raise AssertionError("pty never exited")

    def _take(self, frame: dict[str, Any]) -> None:
        if frame.get("type") == "pty-output":
            self.show(base64.b64decode(frame["data"]), int(frame["offset"]))
        elif frame.get("type") == "pty-exit":
            self.exited.append(frame["pty_id"])


def test_a_terminal_carries_on_through_a_daemon_restart(
    paths: HostPaths, tmp_path: Path
) -> None:
    store = LocalStore(tmp_path / "store.db")

    def serve(backend: HostedTerminalService) -> TestClient:
        return TestClient(
            create_local_app(
                daemon=_Daemon(),
                store=store,
                nonce=NONCE,
                allowed_origin=ORIGIN,
                local_only=True,
                terminal=backend,
            )
        )

    subprotocols = ["vicoa-ws", f"vicoa-local.{NONCE}"]
    lease = {"lease_secs": 300}
    try:
        with serve(HostedTerminalService(paths=paths)) as client:
            with client.websocket_connect("/ws", subprotocols=subprotocols) as ws:
                before = _Renderer(ws)
                pty_id = before.rpc(
                    "pty-spawn",
                    {
                        "cwd": str(tmp_path),
                        "cols": 80,
                        "rows": 24,
                        "command": _sh("echo before-restart; exec cat"),
                        **lease,
                    },
                )["pty_id"]
                before.read_until(b"before-restart")

        with serve(HostedTerminalService(paths=paths)) as client:
            with client.websocket_connect("/ws", subprotocols=subprotocols) as ws:
                after = _Renderer(ws)
                after.output = before.output
                after.shown_through = before.shown_through
                listed = after.rpc("pty-list", {})
                assert [pty["pty_id"] for pty in listed["ptys"]] == [pty_id]
                beat = after.rpc("pty-heartbeat", {"pty_ids": [pty_id], **lease})
                assert beat == {"renewed": [pty_id], "following": []}

                resumed = after.rpc(
                    "pty-attach",
                    {"pty_id": pty_id, "since": after.shown_through, **lease},
                )
                assert resumed["start"] == before.shown_through
                after.show(base64.b64decode(resumed["data"]), resumed["start"])
                after.rpc(
                    "pty-write",
                    {"pty_id": pty_id, "data": base64.b64encode(b"after\n").decode()},
                )
                after.read_until(b"after")
                beat = after.rpc("pty-heartbeat", {"pty_ids": [pty_id], **lease})
                assert beat["following"] == [pty_id]
                assert after.output.count(b"before-restart") == 1

                stopped = client.post(
                    "/api/v1/terminals/stop-all",
                    headers={"Authorization": f"Bearer {NONCE}"},
                )
                assert stopped.status_code == 200
                after.wait_for_exit(pty_id)
    finally:
        store.close()


@pytest.mark.parametrize("home", ["/tmp/h", "/tmp/" + "h" * 120])
def test_each_server_has_a_host_of_its_own(
    monkeypatch: pytest.MonkeyPatch, home: str
) -> None:
    monkeypatch.setenv("HOME", home)
    hosted = default_host_paths("https://agents.vicoa.ai")

    assert default_host_paths("https://Agents.Vicoa.ai/") == hosted
    assert default_host_paths(None) == hosted
    assert default_host_paths("http://localhost:8001").directory != hosted.directory


def test_the_host_keeps_in_order_what_the_daemon_sends_in_order() -> None:
    assert ORDERED_OPS == {m.removeprefix("pty-") for m in PTY_ORDERED_METHODS}
