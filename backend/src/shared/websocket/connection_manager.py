"""In-memory WebSocket connection registry (websocket-migration plan §2.10).

`ConnectionManager` is process-local: it has no cross-replica fan-out, which is
why the `server` process is pinned to a single process until Phase 6 (Redis).
It indexes connections by `user_id` and by room, fans `update`/`ephemeral`
frames out to rooms, and answers presence queries used to gate FCM push.

Connections expose an `outbox` queue rather than a live socket. The endpoint
owns a writer task that drains the outbox; the manager only enqueues, so every
broadcast method is synchronous and never awaits a slow client.

Backpressure (§2.10): the outbox is bounded. A client whose TCP send buffer
fills up stalls `drain_outbox` on `await websocket.send_json`; without a cap,
broadcasters keep enqueuing and the single-pinned process runs out of memory.
On overflow the connection is "shed" via its `on_overflow` callback (the WS
handler closes the socket with policy-violation 1008) and the client recovers
on the next reconnect through `fetch_*` catch-up — no message is lost, only
that one stuck connection is dropped.
"""

import asyncio
import logging
import time
from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

from ..auth.base import PrincipalKind
from .protocol import is_watcher_room, watcher_room
from .watchers import watcher_view

logger = logging.getLogger(__name__)

# How long a reported "desktop foreground" presence stays authoritative without
# a refresh. The desktop client re-asserts foreground on a heartbeat (~25s) while
# the window is focused, so a live focused app comfortably stays inside this
# window. Sized above the WS ping interval (30s) so a briefly-stalled client
# isn't prematurely treated as backgrounded, while a wedged-but-open socket stops
# suppressing phone push within ~75s even if its blur frame never arrives.
_FOREGROUND_TTL_SECONDS = 75.0

# Per-connection outbox cap. Sized so a normal agent burst (a few dozen rapid
# `log_step` messages) doesn't trip it, while a genuinely stuck client can't
# grow memory past ~tens of MB before being shed. Final value is meant to be
# tuned against the Phase 4a load test's slow-consumer scenario; 256 is the
# starting point.
_OUTBOX_MAXSIZE = 256

# How many sessions one connection may watch at once. A client watches the
# session it has open plus the live rows of shared projects in its sidebar —
# tens at most — so this only bounds a misbehaving client's room fan-out.
MAX_WATCHES_PER_CONNECTION = 200

# Cumulative shed count since process start. Read via
# `connections_closed_slow_count()`. 0 in normal operation; sustained
# non-zero is the alert signal for "slow clients / network issues / cap too
# tight". Module-level int — single-threaded asyncio, no lock needed.
_connections_closed_slow = 0


def connections_closed_slow_count() -> int:
    """Total connections shed for slow-consumer backpressure since process start."""
    return _connections_closed_slow


def _running_loop_or_none() -> "asyncio.AbstractEventLoop | None":
    try:
        return asyncio.get_running_loop()
    except RuntimeError:
        return None


@dataclass(slots=True, eq=False)
class Connection:
    """One WebSocket client: its identity, scope, joined rooms, and outbox.

    `eq=False` keeps identity-based equality and hashing so a Connection can
    live in the manager's room sets — two distinct sockets are never "equal".
    """

    connection_id: str
    user_id: str
    scope: str
    rooms: frozenset[str]
    # Set for machine-scoped connections — the daemon's own machine. RPC
    # handler registration keys on it (§2.8); `rpc-register` does not carry it.
    machine_id: str | None = None
    # Set for session-scoped connections — the agent process driving that
    # instance. Its presence here IS the session's liveness (servers/presence).
    instance_id: str | None = None
    # Fired when the outbox overflows. The handler registers a closure that
    # schedules `websocket.close(code=1008)`; kept as a callback rather than a
    # direct WebSocket reference so this shared module stays FastAPI-free.
    on_overflow: Callable[[], None] | None = None
    # Fired when the owning user is revoked (account deleted or API key
    # rotated). The handler registers a closure that schedules
    # `websocket.close(code=4401, reason="credential_revoked")` so the daemon
    # sees the same fatal-auth signal it gets from a REST 401, instead of
    # treating the disconnect as a transient drop and reconnecting. Same
    # FastAPI-free callback contract as ``on_overflow``.
    on_revoked: Callable[[], None] | None = None
    principal_kind: PrincipalKind = "agent"
    # Idempotent guard: once a connection has overflowed and been shed, further
    # broadcasts to it are silent no-ops until the socket closes and
    # ConnectionManager.unregister drops it from the room index.
    overflowed: bool = False
    # Its hello declared `WATCH_STARTED_CAPABILITY`.
    watches_started: bool = False
    # The instance ids behind this connection's `instance:{id}:watchers` room
    # memberships, joined and left at runtime unlike `rooms`, which is fixed at
    # hello. A dashboard watches sessions shared with its user (`watch_instance`
    # / `unwatch_instance`); a runner, the sessions its own one started.
    watching: set[str] = field(default_factory=set)
    # Per-connection access cache for grant-gated reads: instance id →
    # (monotonic time checked, role or None). Owned by `servers.watchers`.
    access_cache: dict[str, tuple[float, str | None]] = field(default_factory=dict)
    # Whether the client behind this connection last reported its window in the
    # foreground. Only the desktop app emits `presence` frames (and only when the
    # user has opted in), so a True here means "a desktop app the user is looking
    # at". Read via `is_desktop_foreground` to suppress FCM phone push. Paired
    # with `foreground_updated` (monotonic seconds) for TTL staleness.
    foreground: bool = False
    foreground_updated: float = 0.0
    outbox: "asyncio.Queue[dict]" = field(
        default_factory=lambda: asyncio.Queue(maxsize=_OUTBOX_MAXSIZE)
    )
    # The event loop that owns `outbox` — the one the WS endpoint's writer
    # task runs on. Captured at construction; None when built outside a
    # running loop (unit tests), in which case enqueue is a direct put.
    loop: "asyncio.AbstractEventLoop | None" = field(
        default_factory=lambda: _running_loop_or_none()
    )

    def enqueue(self, frame: dict) -> None:
        """Queue a frame for the endpoint's writer task to send.

        Safe to call from any thread. Broadcasts fire from `after_commit`
        listeners, and a commit made in a worker thread (every sync endpoint,
        and the ingest path's `run_in_threadpool` block) fires them there —
        but `asyncio.Queue` is not thread-safe, and a `put_nowait` from a
        foreign thread wakes the writer through a plain `call_soon`, which
        does not kick the loop's selector: the frame then waits for whatever
        next wakes the loop. Hop to the owning loop when we are not on it.

        On a full outbox the connection is shed exactly once: counter
        incremented, warning logged, `on_overflow` callback invoked. Further
        enqueues are silent no-ops until the socket actually closes.
        """
        if not self.overflowed:
            self.run_on_loop(lambda: self._put(frame))

    def run_on_loop(self, callback: Callable[[], object]) -> None:
        """Now when already on that loop, soon when called from another thread."""
        loop = self.loop
        if loop is None or _running_loop_or_none() is loop:
            callback()
        elif not loop.is_closed():
            loop.call_soon_threadsafe(callback)

    def _put(self, frame: dict) -> None:
        if self.overflowed:
            return
        try:
            self.outbox.put_nowait(frame)
        except asyncio.QueueFull:
            self._trigger_overflow()

    def _trigger_overflow(self) -> None:
        global _connections_closed_slow
        self.overflowed = True
        _connections_closed_slow += 1
        logger.warning(
            "ws_outbox_overflow_shed conn_id=%s user=%s scope=%s rooms=%s "
            "outbox_max=%d",
            self.connection_id,
            self.user_id,
            self.scope,
            list(self.rooms),
            _OUTBOX_MAXSIZE,
        )
        cb = self.on_overflow
        if cb is None:
            return
        try:
            cb()
        except Exception:
            # Never let a misbehaving handler take the broadcaster down.
            logger.exception(
                "on_overflow callback raised for conn_id=%s", self.connection_id
            )


class ConnectionManager:
    """Process-local registry of WebSocket connections."""

    def __init__(self) -> None:
        self._connections: dict[str, list[Connection]] = defaultdict(list)
        self._rooms: dict[str, set[Connection]] = defaultdict(set)
        # Presence indexes: which agent processes / daemons hold a socket
        # right now. A session or machine id may be connected more than once
        # for a moment (reconnect racing the old socket's teardown), hence
        # sets of connections rather than a single reference.
        self._sessions: dict[str, set[Connection]] = defaultdict(set)
        self._machines: dict[str, set[Connection]] = defaultdict(set)

    def register(self, conn: Connection) -> None:
        """Add a connection to the user index and to each of its rooms."""
        self._connections[conn.user_id].append(conn)
        for room in conn.rooms:
            self._rooms[room].add(conn)
        if conn.scope == "session-scoped" and conn.instance_id:
            self._sessions[conn.instance_id].add(conn)
        elif conn.scope == "machine-scoped" and conn.machine_id:
            self._machines[conn.machine_id].add(conn)

    def unregister(self, conn: Connection) -> None:
        """Remove a connection from every index, leaving no dangling references."""
        peers = self._connections.get(conn.user_id)
        if peers and conn in peers:
            peers.remove(conn)
            if not peers:
                del self._connections[conn.user_id]
        for room in (*conn.rooms, *(watcher_room(i) for i in conn.watching)):
            members = self._rooms.get(room)
            if members is None:
                continue
            members.discard(conn)
            if not members:
                del self._rooms[room]
        conn.watching.clear()
        for key, index in (
            (conn.instance_id, self._sessions),
            (conn.machine_id, self._machines),
        ):
            if not key:
                continue
            members = index.get(key)
            if members is None:
                continue
            members.discard(conn)
            if not members:
                del index[key]

    # ----- watcher rooms (collaboration §9) -----

    def watch(self, conn: Connection, instance_id: str) -> bool:
        """Put a connection in a session's watcher room.

        The caller has already checked the grant — this is membership only.
        False when the connection is at `MAX_WATCHES_PER_CONNECTION`.
        """
        if instance_id in conn.watching:
            return True
        if len(conn.watching) >= MAX_WATCHES_PER_CONNECTION:
            return False
        conn.watching.add(instance_id)
        self._rooms[watcher_room(instance_id)].add(conn)
        return True

    def unwatch(self, conn: Connection, instance_id: str) -> bool:
        """Take a connection out of a session's watcher room, if it was in."""
        if instance_id not in conn.watching:
            return False
        conn.watching.discard(instance_id)
        room = watcher_room(instance_id)
        members = self._rooms.get(room)
        if members is not None:
            members.discard(conn)
            if not members:
                del self._rooms[room]
        return True

    def revoke_watch(
        self, conn: Connection, instance_id: str, reason: str = "access_revoked"
    ) -> None:
        """Evict a watcher whose access is gone, and tell its client so the
        page can stop presenting the session as live."""
        conn.access_cache.pop(instance_id, None)
        if self.unwatch(conn, instance_id):
            conn.enqueue(
                {"type": "watch_revoked", "instance_id": instance_id, "reason": reason}
            )

    def has_watchers(self, instance_id: str) -> bool:
        return bool(self._rooms.get(watcher_room(instance_id)))

    def watch_for_starter(self, starter_id: str, instance_id: str) -> None:
        """Callable from any thread."""
        for conn in tuple(self._sessions.get(starter_id, ())):
            if conn.watches_started:
                conn.run_on_loop(lambda conn=conn: self.watch(conn, instance_id))

    def is_followed_by_starter(self, starter_id: str, instance_id: str) -> bool:
        return any(
            instance_id in conn.watching
            for conn in tuple(self._sessions.get(starter_id, ()))
        )

    def watchers(self) -> dict[str, list[Connection]]:
        """{instance_id: [watching connections]} for every non-empty room."""
        out: dict[str, list[Connection]] = defaultdict(list)
        for conns in self._connections.values():
            for conn in conns:
                for instance_id in tuple(conn.watching):
                    out[instance_id].append(conn)
        return dict(out)

    def connections_of(self, user_id: str) -> list[Connection]:
        return list(self._connections.get(user_id, ()))

    # ----- presence (servers/presence.py reads these) -----

    def is_session_connected(self, instance_id: str) -> bool:
        """Whether the agent process for this instance holds a socket."""
        return bool(self._sessions.get(instance_id))

    def is_machine_connected(self, machine_id: str) -> bool:
        """Whether the daemon for this machine holds a socket."""
        return bool(self._machines.get(machine_id))

    def connected_sessions(self) -> dict[str, str]:
        """{instance_id: user_id} for every session-scoped socket present."""
        return {
            instance_id: next(iter(conns)).user_id
            for instance_id, conns in self._sessions.items()
            if conns
        }

    def connected_machines(self) -> dict[str, str]:
        """{machine_id: user_id} for every machine-scoped socket present."""
        return {
            machine_id: next(iter(conns)).user_id
            for machine_id, conns in self._machines.items()
            if conns
        }

    def users_with_dashboards(self) -> list[str]:
        """Users who currently hold at least one user-scoped connection."""
        return [
            user_id
            for user_id, conns in self._connections.items()
            if any(c.scope == "user-scoped" for c in conns)
        ]

    def broadcast_update(self, user_id: str, payload: dict, rooms: list[str]) -> None:
        """Fan an `update` frame out to every connection in the target rooms.

        Watcher rooms get the grantee view of the payload (`watcher_view`),
        built once and only when a watcher is actually there — an empty
        watcher room costs a dict lookup. A connection reached through an
        owner room is never sent the narrowed copy as well. The owner's own
        runners there get the payload as it is.
        """
        full = {"type": "update", "payload": payload}
        seen = self._fan_out([r for r in rooms if not is_watcher_room(r)], full)
        pending: list[Connection] = []
        for room in rooms:
            if not is_watcher_room(room):
                continue
            for conn in tuple(self._rooms.get(room, ())):
                if conn.connection_id in seen:
                    continue
                if conn.scope == "session-scoped" and conn.user_id == user_id:
                    seen.add(conn.connection_id)
                    conn.enqueue(full)
                else:
                    pending.append(conn)
        if not pending:
            return
        narrowed = watcher_view(
            payload,
            session_connected=self.is_session_connected,
            machine_connected=self.is_machine_connected,
        )
        if narrowed is None:
            return
        frame = {"type": "update", "payload": narrowed}
        for conn in pending:
            if conn.connection_id not in seen:
                seen.add(conn.connection_id)
                conn.enqueue(frame)

    def broadcast_frame(self, rooms: list[str], frame: dict) -> None:
        """Fan an already-shaped frame (verbatim) out to the target rooms.

        Unlike `broadcast_update`, the frame is NOT wrapped in an `update`
        envelope — used for top-level push frames the client dispatches
        directly, e.g. streamed `pty-output`/`pty-exit`. Never to a watcher
        room: a verbatim frame has no grantee view.
        """
        self._fan_out([r for r in rooms if not is_watcher_room(r)], frame)

    def broadcast_ephemeral(self, user_id: str, body: dict) -> None:
        """Send a not-stored `ephemeral` frame to every connection of the user."""
        frame = {"type": "ephemeral", "body": body}
        for conn in self._connections.get(user_id, ()):
            conn.enqueue(frame)

    def has_user_scoped(self, user_id: str) -> bool:
        """Whether the user has a live user-scoped connection (gates FCM push)."""
        return any(c.scope == "user-scoped" for c in self._connections.get(user_id, ()))

    def record_presence(self, conn: Connection, foreground: bool) -> None:
        """Record a `presence` frame's foreground state on a connection.

        Centralises the monotonic timestamp so `is_desktop_foreground`'s TTL
        read and this write share one clock. Called from the WS receive loop
        when a (desktop) client reports its window focus/blur.
        """
        conn.foreground = foreground
        conn.foreground_updated = time.monotonic()

    def is_desktop_foreground(self, user_id: str) -> bool:
        """Whether the user has a connection whose window is currently foreground.

        Used to suppress FCM phone push: if the user is actively looking at the
        desktop app we don't buzz their phone (mirrors the desktop banner's
        "only when unfocused" policy). A stale report (older than the TTL — e.g.
        a wedged socket whose blur frame never arrived) does not count.
        """
        now = time.monotonic()
        return any(
            c.scope == "user-scoped"
            and c.foreground
            and (now - c.foreground_updated) < _FOREGROUND_TTL_SECONDS
            for c in self._connections.get(user_id, ())
        )

    def close_user(self, user_id: str) -> int:
        """Trigger close on every live WS connection owned by `user_id`.

        Used by `delete_user_account` (via the `_internal/close_user` bridge)
        so a deleted user's daemon and any other WS clients drop within
        milliseconds — before the daemon's heartbeat thread can fire another
        REST call that would 404 against the cascade-deleted entities.

        Returns the count of connections signalled. A connection without an
        `on_revoked` callback is counted but does nothing (defensive: lets us
        evolve the close mechanism without breaking older callers). Each
        connection unregisters itself from the manager via the existing
        finally-block in the WS endpoint after the close fires.
        """
        return self._revoke(self._connections.get(user_id, ()))

    def close_user_sessions(self, user_id: str) -> int:
        """`close_user`, but only for connections opened with a person's session.

        A password change does not revoke API keys, and a 4401 would stop a
        daemon for good.
        """
        return self._revoke(
            [
                c
                for c in self._connections.get(user_id, ())
                if c.principal_kind == "user"
            ]
        )

    @staticmethod
    def _revoke(connections: Iterable[Connection]) -> int:
        count = 0
        for conn in connections:
            cb = conn.on_revoked
            count += 1
            if cb is None:
                continue
            try:
                cb()
            except Exception:
                logger.exception(
                    "on_revoked callback raised for conn_id=%s", conn.connection_id
                )
        return count

    def _fan_out(self, rooms: list[str], frame: dict) -> set[str]:
        seen: set[str] = set()
        for room in rooms:
            for conn in tuple(self._rooms.get(room, ())):
                if conn.connection_id not in seen:
                    seen.add(conn.connection_id)
                    conn.enqueue(frame)
        return seen


# Process-wide singleton. The `/ws` endpoint and the `_internal/broadcast`
# receiver share this one registry; it is process-local, which is why the
# `vicoa-server` app is pinned to a single process (§2.10).
connection_manager = ConnectionManager()
