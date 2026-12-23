"""What the terminal RPCs need from whichever object owns the ptys."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Iterable, Optional, Protocol

# (pty_id, chunk, offset): ``offset`` is where the chunk starts in everything
# the pty has printed since it was spawned, so a client that replayed a snapshot
# can drop the part of a chunk the snapshot already held.
OutputCallback = Callable[[str, bytes, int], None]
ExitCallback = Callable[[str, Optional[int]], None]


@dataclass(frozen=True)
class PtySnapshot:
    pty_id: str
    data: bytes
    # Stream offset just past the last byte of output ``data`` replays.
    offset: int
    cols: int
    rows: int
    alt_screen: bool
    # Set when ``data`` is the raw output from a given offset on (an attach
    # ``since``): where it begins. None for a snapshot to redraw from.
    start: int | None = None


@dataclass(frozen=True)
class PtyInfo:
    pty_id: str
    cwd: str
    cols: int
    rows: int
    created_at: float


class TerminalBackend(Protocol):
    def bind(self, *, on_output: OutputCallback, on_exit: ExitCallback) -> None: ...

    def spawn(
        self,
        cwd: str,
        cols: int,
        rows: int,
        command: list[str] | None = None,
        lease_secs: float | None = None,
    ) -> str: ...

    def write(self, pty_id: str, data: bytes) -> None: ...

    def resize(self, pty_id: str, cols: int, rows: int) -> None: ...

    def kill(self, pty_id: str) -> None: ...

    def renew_leases(
        self, pty_ids: Iterable[str], lease_secs: float | None = None
    ) -> list[str]: ...

    def attach(
        self, pty_id: str, lease_secs: float | None = None, since: int | None = None
    ) -> PtySnapshot:
        """Snapshot a live pty and stream its output to this backend's
        callbacks from here on. With ``since``, the snapshot is the output from
        that offset on instead, for a client that already shows the rest.
        ``KeyError`` for an unknown id."""
        ...

    def following(self, pty_ids: Iterable[str]) -> list[str]:
        """Those of ``pty_ids`` whose output reaches this backend's callbacks.
        After a daemon restart the new daemon follows none until a client
        attaches again."""
        ...

    def list_ptys(self) -> list[PtyInfo]: ...

    def kill_all(self) -> None: ...

    def shutdown(self) -> None:
        """Ends the ptys only where they live in this process; hosted ones keep
        running for the next daemon."""
        ...
