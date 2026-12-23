"""The daemon's side of the pty host: a terminal backend whose ptys live there.

If the host can't be started, :class:`HostedTerminalService` holds the ptys in
this process instead, and they end with the daemon.
"""

from __future__ import annotations

import base64
import logging
import os
import socket
import subprocess
import sys
import threading
import time
from typing import Any, Callable, Iterable

from .host_protocol import (
    CODE_INVALID,
    CODE_NOT_FOUND,
    CODE_TIMEOUT,
    HostPaths,
    LineReader,
    build_id,
    default_host_paths,
    encode,
    ensure_private_dir,
)
from .pty_types import ExitCallback, OutputCallback, PtyInfo, PtySnapshot
from .service import TerminalService

logger = logging.getLogger(__name__)

_REQUEST_TIMEOUT_SECONDS = 15.0
_LAUNCH_TIMEOUT_SECONDS = 8.0
_RETIRE_TIMEOUT_SECONDS = 3.0
_POLL_SECONDS = 0.05
_MAX_LOG_BYTES = 1024 * 1024


class HostUnavailable(Exception):
    """The host isn't running (and wasn't asked to start)."""


class _Connection:
    def __init__(
        self,
        sock: socket.socket,
        on_event: Callable[[dict[str, Any]], None],
        on_lost: Callable[[_Connection], None],
    ) -> None:
        self._sock = sock
        self._on_event = on_event
        self._on_lost = on_lost
        self._send_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._next_id = 0
        self._waiting: dict[int, tuple[threading.Event, list[dict[str, Any]]]] = {}
        self._closed = False
        self._reader = threading.Thread(
            target=self._read_loop, name="vicoa-pty-host-client", daemon=True
        )
        self._reader.start()

    @property
    def closed(self) -> bool:
        with self._state_lock:
            return self._closed

    def request(
        self, op: str, timeout: float = _REQUEST_TIMEOUT_SECONDS, **params: Any
    ) -> dict[str, Any]:
        event = threading.Event()
        slot: list[dict[str, Any]] = []
        with self._state_lock:
            if self._closed:
                raise ConnectionError("pty host connection is closed")
            self._next_id += 1
            request_id = self._next_id
            self._waiting[request_id] = (event, slot)
        try:
            with self._send_lock:
                self._sock.sendall(encode({"id": request_id, "op": op, **params}))
            if not event.wait(timeout):
                raise TimeoutError(f"pty host did not answer {op} in {timeout:g}s")
        except OSError as exc:
            raise ConnectionError(f"pty host connection failed: {exc}") from exc
        finally:
            with self._state_lock:
                self._waiting.pop(request_id, None)
        if not slot:
            raise ConnectionError("pty host connection closed")
        reply = slot[0]
        if reply.get("ok"):
            return reply
        message = str(reply.get("error") or f"pty host {op} failed")
        code = reply.get("code")
        if code == CODE_NOT_FOUND:
            raise KeyError(params.get("pty_id", message))
        if code == CODE_INVALID:
            raise ValueError(message)
        if code == CODE_TIMEOUT:
            raise TimeoutError(message)
        raise RuntimeError(message)

    def close(self) -> None:
        with self._state_lock:
            if self._closed:
                return
            self._closed = True
            waiting = list(self._waiting.values())
        try:
            self._sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self._sock.close()
        for event, _ in waiting:
            event.set()

    def _read_loop(self) -> None:
        reader = LineReader()
        try:
            while True:
                chunk = self._sock.recv(65536)
                if not chunk:
                    break
                for message in reader.feed(chunk):
                    if "event" in message:
                        self._on_event(message)
                        continue
                    request_id = message.get("id")
                    with self._state_lock:
                        entry = (
                            self._waiting.get(request_id)
                            if isinstance(request_id, int)
                            else None
                        )
                    if entry is not None:
                        entry[1].append(message)
                        entry[0].set()
        except (OSError, ValueError) as exc:
            logger.debug("pty host connection read ended: %s", exc)
        finally:
            was_open = not self.closed
            self.close()
            if was_open:
                self._on_lost(self)


def host_command(paths: HostPaths) -> list[str]:
    if getattr(sys, "frozen", False):
        command = [sys.executable, "pty-host"]
    else:
        command = [sys.executable, "-m", "vicoa.terminal.host"]
    return [*command, "--dir", os.fspath(paths.directory)]


class HostedTerminalService:
    """Thread-safe."""

    def __init__(
        self,
        *,
        paths: HostPaths | None = None,
        on_output: OutputCallback | None = None,
        on_exit: ExitCallback | None = None,
        launch: bool = True,
    ) -> None:
        self._paths = paths or default_host_paths()
        self._on_output = on_output
        self._on_exit = on_exit
        self._launch = launch
        self._lock = threading.Lock()
        self._connection: _Connection | None = None
        self._fallback: TerminalService | None = None
        self._shut_down = False
        # Offset just past the output passed on for each pty this backend
        # follows; also the set of ptys to report as ended if the host dies.
        self._offsets: dict[str, int] = {}
        self._offsets_lock = threading.Lock()

    def bind(self, *, on_output: OutputCallback, on_exit: ExitCallback) -> None:
        self._on_output = on_output
        self._on_exit = on_exit
        if self._fallback is not None:
            self._fallback.bind(on_output=on_output, on_exit=on_exit)

    # ------------------------------------------------------------------
    # Terminal backend
    # ------------------------------------------------------------------
    def spawn(
        self,
        cwd: str,
        cols: int,
        rows: int,
        command: list[str] | None = None,
        lease_secs: float | None = None,
    ) -> str:
        connection = self._connection_or_fallback(start=True)
        if connection is None:
            return self._require_fallback().spawn(cwd, cols, rows, command, lease_secs)
        params: dict[str, Any] = {
            "cwd": cwd,
            "cols": int(cols),
            "rows": int(rows),
            "env": dict(os.environ),
        }
        if command:
            params["command"] = [str(part) for part in command]
        if lease_secs is not None:
            params["lease_secs"] = lease_secs
        pty_id = str(connection.request("spawn", **params)["pty_id"])
        with self._offsets_lock:
            self._offsets.setdefault(pty_id, 0)
        return pty_id

    def write(self, pty_id: str, data: bytes) -> None:
        if self._fallback is not None:
            self._fallback.write(pty_id, data)
            return
        self._require_connection().request(
            "write", pty_id=pty_id, data=base64.b64encode(data).decode("ascii")
        )

    def resize(self, pty_id: str, cols: int, rows: int) -> None:
        if self._fallback is not None:
            self._fallback.resize(pty_id, cols, rows)
            return
        self._require_connection().request(
            "resize", pty_id=pty_id, cols=int(cols), rows=int(rows)
        )

    def kill(self, pty_id: str) -> None:
        if self._fallback is not None:
            self._fallback.kill(pty_id)
            return
        self._require_connection().request("kill", pty_id=pty_id)

    def renew_leases(
        self, pty_ids: Iterable[str], lease_secs: float | None = None
    ) -> list[str]:
        ids = list(pty_ids)
        if self._fallback is not None:
            return self._fallback.renew_leases(ids, lease_secs)
        connection = self._connection_or_fallback(start=False)
        if connection is None:
            return []
        params: dict[str, Any] = {"pty_ids": ids}
        if lease_secs is not None:
            params["lease_secs"] = lease_secs
        renewed = connection.request("heartbeat", **params).get("renewed")
        return (
            [x for x in renewed if isinstance(x, str)]
            if isinstance(renewed, list)
            else []
        )

    def attach(
        self, pty_id: str, lease_secs: float | None = None, since: int | None = None
    ) -> PtySnapshot:
        if self._fallback is not None:
            return self._fallback.attach(pty_id, lease_secs, since)
        connection = self._connection_or_fallback(start=False)
        if connection is None:
            raise KeyError(pty_id)
        params: dict[str, Any] = {"pty_id": pty_id}
        if lease_secs is not None:
            params["lease_secs"] = lease_secs
        if since is not None:
            params["since"] = since
        reply = connection.request("attach", **params)
        offset = int(reply["offset"])
        with self._offsets_lock:
            # Already followed: keep passing output on without a gap, for the
            # other clients watching it. New: start just past the snapshot.
            self._offsets.setdefault(pty_id, offset)
        return PtySnapshot(
            pty_id=pty_id,
            data=base64.b64decode(str(reply.get("data") or "")),
            offset=offset,
            cols=int(reply["cols"]),
            rows=int(reply["rows"]),
            alt_screen=bool(reply.get("alt_screen")),
            start=int(reply["start"]) if since is not None else None,
        )

    def following(self, pty_ids: Iterable[str]) -> list[str]:
        if self._fallback is not None:
            return self._fallback.following(pty_ids)
        with self._offsets_lock:
            return [pty_id for pty_id in pty_ids if pty_id in self._offsets]

    def list_ptys(self) -> list[PtyInfo]:
        if self._fallback is not None:
            return self._fallback.list_ptys()
        connection = self._connection_or_fallback(start=False)
        if connection is None:
            return []
        raw = connection.request("list").get("ptys")
        return [
            PtyInfo(
                pty_id=str(item["pty_id"]),
                cwd=str(item["cwd"]),
                cols=int(item["cols"]),
                rows=int(item["rows"]),
                created_at=float(item["created_at"]),
            )
            for item in (raw if isinstance(raw, list) else [])
            if isinstance(item, dict)
        ]

    def kill_all(self) -> None:
        if self._fallback is not None:
            self._fallback.kill_all()
            return
        connection = self._connection_or_fallback(start=False)
        if connection is not None:
            connection.request("kill_all")

    def shutdown(self) -> None:
        with self._lock:
            self._shut_down = True
            connection = self._connection
            self._connection = None
        if connection is not None:
            connection.close()
        if self._fallback is not None:
            self._fallback.shutdown()

    # ------------------------------------------------------------------
    # Connection
    # ------------------------------------------------------------------
    def _require_connection(self) -> _Connection:
        connection = self._connection_or_fallback(start=False)
        if connection is None:
            raise KeyError("pty host is not running")
        return connection

    def _require_fallback(self) -> TerminalService:
        fallback = self._fallback
        if fallback is None:
            raise RuntimeError("terminal backend has no fallback")
        return fallback

    def _connection_or_fallback(self, *, start: bool) -> _Connection | None:
        """None means: use the fallback, or nothing is running."""
        with self._lock:
            if self._fallback is not None:
                return None
            if self._connection is not None and not self._connection.closed:
                return self._connection
            if self._shut_down:
                raise RuntimeError("terminal backend is shut down")
            try:
                self._connection = self._open(start=start)
            except HostUnavailable:
                return None
            except (OSError, RuntimeError, TimeoutError) as exc:
                if not start:
                    return None
                logger.warning(
                    "pty host unavailable (%s); terminals will end with the daemon",
                    exc,
                )
                self._fallback = TerminalService()
                if self._on_output is not None and self._on_exit is not None:
                    self._fallback.bind(
                        on_output=self._on_output, on_exit=self._on_exit
                    )
                return None
            return self._connection

    def _open(self, *, start: bool) -> _Connection:
        greeted = self._greet()
        if greeted is not None:
            connection, hello = greeted
            if hello.get("build") == build_id() or int(hello.get("ptys") or 0) > 0:
                return connection
            # An idle host left by another build: retire it, so new terminals
            # run this build's code.
            self._retire(connection)
        if not start or not self._launch:
            raise HostUnavailable()
        self._start_host()
        deadline = time.monotonic() + _LAUNCH_TIMEOUT_SECONDS
        while time.monotonic() < deadline:
            greeted = self._greet()
            if greeted is not None:
                return greeted[0]
            time.sleep(_POLL_SECONDS)
        raise TimeoutError(
            f"pty host did not start within {_LAUNCH_TIMEOUT_SECONDS:g}s"
        )

    def _greet(self) -> tuple[_Connection, dict[str, Any]] | None:
        """None when no host answers, including one that is exiting and whose
        socket still takes connections."""
        connection = self._connect()
        if connection is None:
            return None
        try:
            return connection, connection.request("hello")
        except ConnectionError:
            connection.close()
            return None

    def _connect(self) -> _Connection | None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            sock.connect(os.fspath(self._paths.socket))
        except (FileNotFoundError, ConnectionRefusedError):
            sock.close()
            return None
        except OSError:
            sock.close()
            raise
        return _Connection(sock, self._handle_event, self._handle_lost)

    def _retire(self, connection: _Connection) -> None:
        try:
            connection.request("shutdown", timeout=_RETIRE_TIMEOUT_SECONDS)
        except (ConnectionError, TimeoutError):
            pass
        connection.close()
        deadline = time.monotonic() + _RETIRE_TIMEOUT_SECONDS
        while time.monotonic() < deadline:
            probe = self._connect()
            if probe is None:
                return
            probe.close()
            time.sleep(_POLL_SECONDS)

    def _start_host(self) -> None:
        ensure_private_dir(self._paths.directory)
        log_path = self._paths.log
        try:
            mode = "w" if log_path.stat().st_size > _MAX_LOG_BYTES else "a"
        except FileNotFoundError:
            mode = "a"
        with open(log_path, mode, encoding="utf-8") as log_file:
            process = subprocess.Popen(
                host_command(self._paths),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=log_file,
                cwd=os.path.expanduser("~"),
                start_new_session=True,
                close_fds=True,
            )
        logger.info("started pty host (pid %d)", process.pid)
        # Reaped here while this daemon lives; after that, by init.
        threading.Thread(
            target=process.wait, name="vicoa-pty-host-reap", daemon=True
        ).start()

    # ------------------------------------------------------------------
    # Events
    # ------------------------------------------------------------------
    def _handle_event(self, message: dict[str, Any]) -> None:
        pty_id = message.get("pty_id")
        if not isinstance(pty_id, str):
            return
        if message.get("event") == "output":
            self._forward_output(pty_id, message)
        elif message.get("event") == "exit":
            with self._offsets_lock:
                self._offsets.pop(pty_id, None)
            exit_code = message.get("exit_code")
            callback = self._on_exit
            if callback is not None:
                callback(pty_id, exit_code if isinstance(exit_code, int) else None)

    def _forward_output(self, pty_id: str, message: dict[str, Any]) -> None:
        try:
            data = base64.b64decode(str(message.get("data") or ""))
            offset = int(message.get("offset") or 0)
        except (ValueError, TypeError):
            return
        end = offset + len(data)
        with self._offsets_lock:
            passed = self._offsets.get(pty_id, offset)
            if end <= passed:
                return
            if offset < passed:
                data = data[passed - offset :]
                offset = passed
            self._offsets[pty_id] = end
        callback = self._on_output
        if callback is not None and data:
            callback(pty_id, data, offset)

    def _handle_lost(self, lost: _Connection) -> None:
        """The host drops a connection that stopped reading, so try to follow the
        same ptys again; if the host is gone, so are its shells."""
        with self._lock:
            if self._shut_down or self._connection is not lost:
                return
            self._connection = None
        with self._offsets_lock:
            followed = list(self._offsets)
        if not followed:
            return
        threading.Thread(
            target=self._refollow,
            args=(followed,),
            name="vicoa-pty-host-refollow",
            daemon=True,
        ).start()

    def _refollow(self, pty_ids: list[str]) -> None:
        connection = self._connection_or_fallback(start=False)
        for pty_id in pty_ids:
            with self._offsets_lock:
                passed = self._offsets.get(pty_id)
            if passed is None:
                continue  # it ended meanwhile, and its exit was passed on
            if connection is not None:
                try:
                    reply = connection.request("attach", pty_id=pty_id, since=passed)
                except (
                    KeyError,
                    ConnectionError,
                    TimeoutError,
                    RuntimeError,
                    ValueError,
                ):
                    pass
                else:
                    self._forward_output(
                        pty_id,
                        {"data": reply.get("data"), "offset": reply.get("start")},
                    )
                    continue
            with self._offsets_lock:
                known = self._offsets.pop(pty_id, None) is not None
            callback = self._on_exit
            if known and callback is not None:
                callback(pty_id, None)


def create_terminal_backend(
    server_url: str | None = None,
) -> TerminalService | HostedTerminalService:
    """``VICOA_PTY_HOST=0`` keeps the ptys in the daemon's own process."""
    if os.name != "posix" or os.environ.get("VICOA_PTY_HOST") == "0":
        return TerminalService()
    return HostedTerminalService(paths=default_host_paths(server_url))
