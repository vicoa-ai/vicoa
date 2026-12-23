"""The pty host: the process that owns the terminal tabs' shells.

The daemon starts it (``vicoa pty-host``, or ``python -m vicoa.terminal.host``
from source) in a session of its own, so the shells outlive an app update, a
daemon restart and a daemon crash. A desktop quit asks the daemon to
``kill_all`` first, so quitting still ends them.

Every module the host needs is imported at startup. After an app update the
host keeps running from the replaced bundle, whose files are gone: a module
imported late would fail to load.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import errno
import fcntl
import logging
import os
import queue
import signal
import socket
import sys
import threading
import time
import uuid
from dataclasses import asdict
from pathlib import Path
from typing import Any

from .host_protocol import (
    CODE_FAILED,
    CODE_INVALID,
    CODE_NOT_FOUND,
    CODE_TIMEOUT,
    ORDERED_OPS,
    PROTOCOL_VERSION,
    HostPaths,
    LineReader,
    build_id,
    default_host_paths,
    encode,
    ensure_private_dir,
)
from .service import TerminalService

logger = logging.getLogger("vicoa.pty_host")

IDLE_EXIT_SECONDS = 60.0
# Longer than the renderer's 300s lease (pty-transport.ts), which reaps a leased
# pty first; this ends the unleased ones an old client left behind.
ORPHAN_EXIT_SECONDS = 15 * 60.0
_TICK_SECONDS = 1.0
_MAX_PENDING_BYTES = 32 * 1024 * 1024
# How long a new host waits for a host that is shutting down to let go.
_LOCK_WAIT_SECONDS = 3.0


class _HostError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class _Connection:
    def __init__(self, host: PtyHost, sock: socket.socket) -> None:
        self._host = host
        self._sock = sock
        self._outbox: queue.Queue[bytes | None] = queue.Queue()
        self._ordered: queue.Queue[dict[str, Any] | None] = queue.Queue()
        self._pending_bytes = 0
        self._lock = threading.Lock()
        self._closed = False
        self.subscriptions: set[str] = set()

    def start(self) -> None:
        for target, name in (
            (self._read_loop, "reader"),
            (self._write_loop, "writer"),
            (self._ordered_loop, "ordered"),
        ):
            threading.Thread(
                target=target, name=f"vicoa-pty-host-{name}", daemon=True
            ).start()

    def subscribe(self, pty_id: str) -> None:
        with self._lock:
            self.subscriptions.add(pty_id)

    def unsubscribe(self, pty_id: str) -> None:
        with self._lock:
            self.subscriptions.discard(pty_id)

    def is_subscribed(self, pty_id: str) -> bool:
        with self._lock:
            return pty_id in self.subscriptions

    def send(self, frame: bytes) -> None:
        with self._lock:
            if self._closed:
                return
            if self._pending_bytes + len(frame) > _MAX_PENDING_BYTES:
                overflow = True
            else:
                overflow = False
                self._pending_bytes += len(frame)
                self._outbox.put(frame)
        if overflow:
            logger.warning("client stopped reading; dropping its connection")
            self.close()

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
        try:
            self._sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self._sock.close()
        self._outbox.put(None)
        self._ordered.put(None)
        self._host.forget(self)

    def _read_loop(self) -> None:
        reader = LineReader()
        try:
            while True:
                chunk = self._sock.recv(65536)
                if not chunk:
                    break
                for message in reader.feed(chunk):
                    if message.get("op") in ORDERED_OPS:
                        self._ordered.put(message)
                    else:
                        threading.Thread(
                            target=self._handle,
                            args=(message,),
                            name="vicoa-pty-host-request",
                            daemon=True,
                        ).start()
        except (OSError, ValueError) as exc:
            logger.info("client connection ended: %s", exc)
        finally:
            self.close()

    def _write_loop(self) -> None:
        while True:
            frame = self._outbox.get()
            if frame is None:
                return
            with self._lock:
                self._pending_bytes -= len(frame)
            try:
                self._sock.sendall(frame)
            except OSError:
                self.close()
                return

    def _ordered_loop(self) -> None:
        while True:
            message = self._ordered.get()
            if message is None:
                return
            self._handle(message)

    def _handle(self, message: dict[str, Any]) -> None:
        request_id = message.get("id")
        try:
            result = self._host.dispatch(self, str(message.get("op")), message)
            reply: dict[str, Any] = {"id": request_id, "ok": True, **result}
        except _HostError as exc:
            reply = {"id": request_id, "ok": False, "code": exc.code, "error": str(exc)}
        except KeyError as exc:
            reply = {
                "id": request_id,
                "ok": False,
                "code": CODE_NOT_FOUND,
                "error": f"unknown pty_id: {exc.args[0] if exc.args else exc}",
            }
        except TimeoutError as exc:
            reply = {
                "id": request_id,
                "ok": False,
                "code": CODE_TIMEOUT,
                "error": str(exc),
            }
        except (ValueError, TypeError) as exc:
            reply = {
                "id": request_id,
                "ok": False,
                "code": CODE_INVALID,
                "error": str(exc),
            }
        except Exception as exc:
            # The client gets the error as a reply (and the daemon passes it on
            # as an RPC error); the host itself must keep serving the others.
            logger.exception("pty host request %s failed", message.get("op"))
            reply = {
                "id": request_id,
                "ok": False,
                "code": CODE_FAILED,
                "error": str(exc),
            }
        if request_id is not None:
            self.send(encode(reply))


class PtyHost:
    def __init__(
        self,
        paths: HostPaths,
        *,
        idle_exit_seconds: float = IDLE_EXIT_SECONDS,
        orphan_exit_seconds: float = ORPHAN_EXIT_SECONDS,
    ) -> None:
        self._paths = paths
        self._idle_exit_seconds = idle_exit_seconds
        self._orphan_exit_seconds = orphan_exit_seconds
        self._service = TerminalService(
            on_output=self._on_output, on_exit=self._on_exit
        )
        self._connections: set[_Connection] = set()
        self._connections_lock = threading.Lock()
        self._stop = threading.Event()
        self._build = build_id()

    # ------------------------------------------------------------------
    # Serving
    # ------------------------------------------------------------------
    def serve(self) -> int:
        ensure_private_dir(self._paths.directory)
        lock_fd = self._acquire_lock()
        if lock_fd is None:
            logger.info("another pty host holds %s; exiting", self._paths.lock)
            return 0
        listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            try:
                os.unlink(self._paths.socket)
            except FileNotFoundError:
                pass
            listener.bind(os.fspath(self._paths.socket))
            os.chmod(self._paths.socket, 0o600)
            listener.listen(16)
            listener.settimeout(_TICK_SECONDS)
            logger.info(
                "pty host %d serving %s (protocol %d)",
                os.getpid(),
                self._paths.socket,
                PROTOCOL_VERSION,
            )
            self._accept_until_done(listener)
        finally:
            listener.close()
            try:
                os.unlink(self._paths.socket)
            except FileNotFoundError:
                pass
            with self._connections_lock:
                connections = list(self._connections)
            for connection in connections:
                connection.close()
            self._service.shutdown()
            os.close(lock_fd)
            logger.info("pty host %d exited", os.getpid())
        return 0

    def stop(self) -> None:
        self._stop.set()

    def forget(self, connection: _Connection) -> None:
        with self._connections_lock:
            self._connections.discard(connection)

    def _acquire_lock(self) -> int | None:
        fd = os.open(self._paths.lock, os.O_RDWR | os.O_CREAT, 0o600)
        deadline = time.monotonic() + _LOCK_WAIT_SECONDS
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return fd
            except OSError as exc:
                if exc.errno not in (errno.EWOULDBLOCK, errno.EAGAIN):
                    os.close(fd)
                    raise
            if time.monotonic() >= deadline:
                os.close(fd)
                return None
            time.sleep(0.05)

    def _accept_until_done(self, listener: socket.socket) -> None:
        idle_since: float | None = time.monotonic()
        orphaned_since: float | None = None
        while not self._stop.is_set():
            try:
                sock, _ = listener.accept()
            except socket.timeout:
                sock = None
            if sock is not None:
                sock.settimeout(None)
                connection = _Connection(self, sock)
                with self._connections_lock:
                    self._connections.add(connection)
                connection.start()
            now = time.monotonic()
            pty_count = len(self._service.list_ptys())
            with self._connections_lock:
                connection_count = len(self._connections)
            if pty_count:
                idle_since = None
            elif idle_since is None:
                idle_since = now
            if pty_count and not connection_count:
                orphaned_since = orphaned_since or now
            else:
                orphaned_since = None
            if idle_since is not None and now - idle_since >= self._idle_exit_seconds:
                logger.info("no terminals for %.0fs; exiting", now - idle_since)
                return
            if (
                orphaned_since is not None
                and now - orphaned_since >= self._orphan_exit_seconds
            ):
                logger.info(
                    "no client for %.0fs; ending %d terminal(s)",
                    now - orphaned_since,
                    pty_count,
                )
                return

    # ------------------------------------------------------------------
    # Requests
    # ------------------------------------------------------------------
    def dispatch(
        self, connection: _Connection, op: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        if op == "hello":
            return {
                "protocol": PROTOCOL_VERSION,
                "pid": os.getpid(),
                "build": self._build,
                "ptys": len(self._service.list_ptys()),
            }
        if op == "spawn":
            return self._spawn(connection, message)
        if op == "write":
            raw = message.get("data")
            if not isinstance(raw, str):
                raise ValueError("write requires base64 data")
            try:
                data = base64.b64decode(raw, validate=True)
            except binascii.Error as exc:
                raise ValueError("write data is not valid base64") from exc
            self._service.write(_pty_id(message), data)
            return {}
        if op == "resize":
            self._service.resize(
                _pty_id(message), cols=_int(message, "cols"), rows=_int(message, "rows")
            )
            return {}
        if op == "kill":
            self._service.kill(_pty_id(message))
            return {}
        if op == "heartbeat":
            raw_ids = message.get("pty_ids")
            if not isinstance(raw_ids, list):
                raise ValueError("heartbeat requires a pty_ids list")
            pty_ids = [x for x in raw_ids if isinstance(x, str) and x]
            return {
                "renewed": self._service.renew_leases(
                    pty_ids, lease_secs=_lease(message)
                )
            }
        if op == "attach":
            return self._attach(connection, message)
        if op == "list":
            return {"ptys": [asdict(info) for info in self._service.list_ptys()]}
        if op == "kill_all":
            self._service.kill_all()
            return {}
        if op == "shutdown":
            self.stop()
            return {}
        raise _HostError(CODE_INVALID, f"unknown op: {op}")

    def _spawn(
        self, connection: _Connection, message: dict[str, Any]
    ) -> dict[str, Any]:
        cwd = message.get("cwd")
        if not isinstance(cwd, str) or not cwd.strip():
            raise ValueError("spawn requires a cwd")
        command = message.get("command")
        env = message.get("env")
        pty_id = uuid.uuid4().hex
        # Subscribed before the shell exists, so its first output is routed.
        connection.subscribe(pty_id)
        try:
            self._service.spawn(
                cwd=cwd,
                cols=_int(message, "cols"),
                rows=_int(message, "rows"),
                command=[str(part) for part in command]
                if isinstance(command, list) and command
                else None,
                lease_secs=_lease(message),
                env={str(k): str(v) for k, v in env.items()}
                if isinstance(env, dict)
                else None,
                pty_id=pty_id,
            )
        except Exception:
            connection.unsubscribe(pty_id)
            raise
        return {"pty_id": pty_id}

    def _attach(
        self, connection: _Connection, message: dict[str, Any]
    ) -> dict[str, Any]:
        pty_id = _pty_id(message)
        since = message.get("since")
        if since is not None and (
            isinstance(since, bool) or not isinstance(since, int)
        ):
            raise ValueError("since must be an integer")
        already = connection.is_subscribed(pty_id)
        # Subscribed before the snapshot: a chunk printed in between reaches the
        # client twice, and its offset tells the client which copy to drop.
        connection.subscribe(pty_id)
        try:
            snapshot = self._service.attach(
                pty_id, lease_secs=_lease(message), since=since
            )
        except KeyError:
            if not already:
                connection.unsubscribe(pty_id)
            raise
        reply: dict[str, Any] = {
            "pty_id": pty_id,
            "data": base64.b64encode(snapshot.data).decode("ascii"),
            "offset": snapshot.offset,
            "cols": snapshot.cols,
            "rows": snapshot.rows,
            "alt_screen": snapshot.alt_screen,
        }
        if snapshot.start is not None:
            reply["start"] = snapshot.start
        return reply

    # ------------------------------------------------------------------
    # Events
    # ------------------------------------------------------------------
    def _subscribers(self, pty_id: str) -> list[_Connection]:
        with self._connections_lock:
            connections = list(self._connections)
        return [c for c in connections if c.is_subscribed(pty_id)]

    def _on_output(self, pty_id: str, data: bytes, offset: int) -> None:
        subscribers = self._subscribers(pty_id)
        if not subscribers:
            return
        frame = encode(
            {
                "event": "output",
                "pty_id": pty_id,
                "data": base64.b64encode(data).decode("ascii"),
                "offset": offset,
            }
        )
        for connection in subscribers:
            connection.send(frame)

    def _on_exit(self, pty_id: str, exit_code: int | None) -> None:
        frame = encode({"event": "exit", "pty_id": pty_id, "exit_code": exit_code})
        for connection in self._subscribers(pty_id):
            connection.send(frame)
            connection.unsubscribe(pty_id)


def _pty_id(message: dict[str, Any]) -> str:
    pty_id = message.get("pty_id")
    if not isinstance(pty_id, str) or not pty_id:
        raise ValueError("pty_id is required")
    return pty_id


def _int(message: dict[str, Any], key: str) -> int:
    value = message.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{key} must be an integer")
    return value


def _lease(message: dict[str, Any]) -> float | None:
    raw = message.get("lease_secs")
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or raw <= 0:
        return None
    return float(raw)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="vicoa pty-host")
    parser.add_argument("--dir", help="Directory for the socket, lock and log")
    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        stream=sys.stderr,
    )
    paths = HostPaths(Path(args.dir)) if args.dir else default_host_paths()
    host = PtyHost(paths)
    signal.signal(signal.SIGTERM, lambda *_: host.stop())
    signal.signal(signal.SIGINT, lambda *_: host.stop())
    # Started in a session of its own; a stray hangup must not end the shells.
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    return host.serve()


if __name__ == "__main__":
    sys.exit(main())
