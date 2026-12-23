"""Wire format and file locations shared by the pty host and its clients.

The host listens on a unix socket in a private directory. Each message is one
line of JSON:

* request ``{"id": <int>, "op": <str>, ...params}``
* reply ``{"id": <int>, "ok": true, ...result}`` or
  ``{"id": <int>, "ok": false, "code": <str>, "error": <str>}``
* event ``{"event": "output", "pty_id", "data": <base64>, "offset"}`` or
  ``{"event": "exit", "pty_id", "exit_code"}``, sent only to the connections
  subscribed to that pty (the one that spawned it, and any that attached).

The protocol version is part of the socket's file name, so a client never
reaches a host that speaks another version: after an update that changes it,
the new daemon starts a host of its own and the old one's terminals end with
their leases.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from vicoa.machine_state import normalize_base_url

PROTOCOL_VERSION = 1

CODE_NOT_FOUND = "not_found"
CODE_INVALID = "invalid"
CODE_TIMEOUT = "timeout"
CODE_FAILED = "failed"

ORDERED_OPS = frozenset({"write", "resize", "kill"})

# An attach reply carries up to the whole scrollback, base64-encoded.
MAX_MESSAGE_BYTES = 8 * 1024 * 1024

# sun_path holds 104 bytes on macOS, 108 on Linux, the terminating NUL included.
_MAX_SOCKET_PATH = 100


@dataclass(frozen=True)
class HostPaths:
    directory: Path

    @property
    def socket(self) -> Path:
        return self.directory / f"v{PROTOCOL_VERSION}.sock"

    @property
    def lock(self) -> Path:
        return self.directory / f"v{PROTOCOL_VERSION}.lock"

    @property
    def log(self) -> Path:
        return self.directory / "host.log"


def default_host_paths(server_url: str | None = None) -> HostPaths:
    """One host per server: ``kill_all`` and ``list`` must not reach the
    terminals of a daemon connected somewhere else on this machine."""
    server = hashlib.sha256(normalize_base_url(server_url).encode()).hexdigest()[:8]
    paths = HostPaths(Path.home() / ".vicoa" / "pty-host" / server)
    if len(os.fsencode(paths.socket)) > _MAX_SOCKET_PATH:
        # Not nested: only the leaf's ownership is checked, and /tmp is shared.
        paths = HostPaths(Path(f"/tmp/vicoa-pty-host-{os.getuid()}-{server}"))
    return paths


def ensure_private_dir(directory: Path) -> None:
    """Create ``directory`` readable by this user only; refuse one another
    user owns, since its socket would hand them our shells."""
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    status = directory.stat()
    if status.st_uid != os.getuid():
        raise PermissionError(f"{directory} is owned by another user")
    if status.st_mode & 0o077:
        os.chmod(directory, 0o700)


def encode(message: dict[str, Any]) -> bytes:
    return json.dumps(message, separators=(",", ":")).encode("utf-8") + b"\n"


class LineReader:
    def __init__(self) -> None:
        self._buffer = bytearray()

    def feed(self, chunk: bytes) -> list[dict[str, Any]]:
        self._buffer.extend(chunk)
        messages: list[dict[str, Any]] = []
        while True:
            newline = self._buffer.find(b"\n")
            if newline == -1:
                if len(self._buffer) > MAX_MESSAGE_BYTES:
                    raise ValueError("pty host message too large")
                return messages
            line = bytes(self._buffer[:newline])
            del self._buffer[: newline + 1]
            if not line.strip():
                continue
            message = json.loads(line)
            if isinstance(message, dict):
                messages.append(message)


def build_id() -> str:
    if getattr(sys, "frozen", False):
        target = Path(sys.executable).resolve()
        stamps = [target]
    else:
        target = Path(__file__).resolve().parent
        stamps = sorted(target.glob("*.py"))
    try:
        newest = max(path.stat().st_mtime_ns for path in stamps)
    except (OSError, ValueError):
        newest = 0
    return f"{target}:{newest}"
