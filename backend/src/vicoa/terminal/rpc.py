"""Shared pty-* RPC handlers.

Used by BOTH the desktop local server (``vicoa/local_server/rpc.py``, over the
127.0.0.1 socket) and the cloud machine daemon (``machine_daemon.py``, for
terminals opened on this machine *from another device* through the relay).
Keeping the dispatch here means the local and remote paths can never drift.

Each handler drives a :class:`~vicoa.terminal.pty_types.TerminalBackend`.
Output does not flow through these calls — ``pty-spawn`` returns
``{"pty_id": …}`` and the bytes arrive asynchronously via the backend's
``on_output``/``on_exit`` callbacks (pushed as ``pty-output``/``pty-exit``
frames by whichever transport owns the backend). Each ``pty-output`` frame
carries ``offset``, where its bytes start in the pty's output, so a client that
replayed a ``pty-attach`` snapshot can drop what the snapshot already showed.
"""

from __future__ import annotations

import base64
import binascii
from typing import Any

from vicoa.terminal.pty_types import TerminalBackend

# The pty methods this module dispatches. Callers advertise these (local server
# via ``LOCAL_ONLY_RPC_METHODS``, cloud daemon via ``_supported_rpc_methods``).
PTY_RPC_METHODS: tuple[str, ...] = (
    "pty-spawn",
    "pty-write",
    "pty-resize",
    "pty-kill",
    "pty-heartbeat",
    "pty-attach",
    "pty-list",
)

# Pty methods whose order at the daemon MUST match the order the client sent
# them — a keystroke byte stream, its interleaved window resizes, and the final
# kill. The client pipelines these (fire-and-forget, no per-keystroke ack) so
# typing isn't serialized at one round-trip per key; to keep that safe the WS
# layers route these to a single ordered worker instead of the parallel RPC
# pool, where two keystrokes could otherwise land on different threads and
# reorder. ``pty-spawn`` and ``pty-heartbeat`` are intentionally excluded:
# spawn is awaited one-at-a-time by the client (and may block on fork/exec,
# which must not stall other terminals' input), and heartbeat only renews a
# lease (order-independent).
PTY_ORDERED_METHODS: frozenset[str] = frozenset({"pty-write", "pty-resize", "pty-kill"})


def handle_pty_rpc(
    terminal: TerminalBackend, method: str, params: dict[str, Any]
) -> dict[str, Any] | None:
    """Handle a pty-* method, returning its result dict.

    Returns ``None`` (never a valid pty result) when ``method`` is not a pty
    method, so the caller can fall through to its other handlers. Errors are
    returned as ``{"error": …}`` dicts — the same convention the daemon uses —
    so the renderer sees a normal ``rpc-result``.
    """
    if method not in PTY_RPC_METHODS:
        return None
    try:
        if method == "pty-spawn":
            return _pty_spawn(terminal, params)
        if method == "pty-write":
            return _pty_write(terminal, params)
        if method == "pty-resize":
            return _pty_resize(terminal, params)
        if method == "pty-kill":
            return _pty_kill(terminal, params)
        if method == "pty-attach":
            return _pty_attach(terminal, params)
        if method == "pty-list":
            return _pty_list(terminal)
        return _pty_heartbeat(terminal, params)
    except KeyError as exc:
        return {"error": f"unknown pty_id: {exc.args[0] if exc.args else exc}"}
    except TimeoutError as exc:
        # A tty whose reader stopped draining (see PTY_WRITE_TIMEOUT_S). The
        # remainder of that one write is lost; the worker stays free for the
        # other terminals' input rather than blocking on it forever.
        return {"error": str(exc)}
    except (ValueError, RuntimeError) as exc:
        return {"error": str(exc)}


def _pty_spawn(terminal: TerminalBackend, params: dict[str, Any]) -> dict[str, Any]:
    cwd = params.get("cwd")
    if not isinstance(cwd, str) or not cwd.strip():
        return {"error": "pty-spawn requires a cwd"}
    command_param = params.get("command")
    command: list[str] | None = None
    if isinstance(command_param, list) and command_param:
        command = [str(part) for part in command_param]
    pty_id = terminal.spawn(
        cwd=cwd,
        cols=int(params.get("cols") or 80),
        rows=int(params.get("rows") or 24),
        command=command,
        lease_secs=_lease_secs(params),
    )
    # `ordered_input` tells the client this daemon applies pty input
    # (write/resize/kill) in receive order (§ PTY_ORDERED_METHODS), so it's safe
    # to pipeline keystrokes fire-and-forget. Absent on daemons that predate the
    # ordered path — the client then keeps the awaited, one-in-flight path so
    # their parallel RPC pool can't reorder keystrokes. Present here for both the
    # local server and the cloud daemon, which share this handler.
    # `attachable` tells the client it may keep the pty_id and `pty-attach` to
    # it later (after a reload or a daemon restart); an older daemon omits it.
    return {"pty_id": pty_id, "ordered_input": True, "attachable": True}


def _lease_secs(params: dict[str, Any]) -> float | None:
    """A positive ``lease_secs`` opts the session into lease-reaping; anything
    else (absent, non-numeric, <= 0) leaves it unmanaged — the legacy path for
    clients that don't heartbeat."""
    raw = params.get("lease_secs")
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    return float(raw) if raw > 0 else None


def _pty_write(terminal: TerminalBackend, params: dict[str, Any]) -> dict[str, Any]:
    pty_id = str(params.get("pty_id") or "")
    raw = params.get("data")
    if not isinstance(raw, str):
        return {"error": "pty-write requires base64 data"}
    try:
        data = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError):
        return {"error": "pty-write data is not valid base64"}
    terminal.write(pty_id, data)
    return {}


def _pty_resize(terminal: TerminalBackend, params: dict[str, Any]) -> dict[str, Any]:
    terminal.resize(
        str(params.get("pty_id") or ""),
        cols=int(params.get("cols") or 80),
        rows=int(params.get("rows") or 24),
    )
    return {}


def _pty_kill(terminal: TerminalBackend, params: dict[str, Any]) -> dict[str, Any]:
    terminal.kill(str(params.get("pty_id") or ""))
    return {}


def _pty_heartbeat(terminal: TerminalBackend, params: dict[str, Any]) -> dict[str, Any]:
    """Renew the lease on the client's still-live ptys. ``renewed`` echoes the
    ids the daemon still has, so a client can tell when one was already reaped;
    ``following`` the ones whose output this daemon passes on, so a client can
    tell when a restarted daemon needs a ``pty-attach`` ``since`` to resume."""
    raw_ids = params.get("pty_ids")
    if not isinstance(raw_ids, list):
        return {"error": "pty-heartbeat requires a pty_ids list"}
    pty_ids = [x for x in raw_ids if isinstance(x, str) and x]
    renewed = terminal.renew_leases(pty_ids, lease_secs=_lease_secs(params))
    return {"renewed": renewed, "following": terminal.following(renewed)}


def _pty_attach(terminal: TerminalBackend, params: dict[str, Any]) -> dict[str, Any]:
    """Snapshot a live pty for a client that lost its view of it, and send its
    output to this transport from here on. ``offset`` is where the snapshot
    ends in the pty's output; later ``pty-output`` frames say where they start.

    With ``since`` (an offset the client already shows output up to), ``data``
    is the output from there on and ``start`` where it begins: later than
    ``since`` when the daemon no longer holds that much.
    """
    pty_id = str(params.get("pty_id") or "")
    if not pty_id:
        return {"error": "pty-attach requires a pty_id"}
    since = params.get("since")
    if since is not None and (
        isinstance(since, bool) or not isinstance(since, int) or since < 0
    ):
        return {"error": "pty-attach since must be a non-negative integer"}
    snapshot = terminal.attach(pty_id, lease_secs=_lease_secs(params), since=since)
    reply: dict[str, Any] = {
        "pty_id": snapshot.pty_id,
        "data": base64.b64encode(snapshot.data).decode("ascii"),
        "offset": snapshot.offset,
        "cols": snapshot.cols,
        "rows": snapshot.rows,
        "alt_screen": snapshot.alt_screen,
        "ordered_input": True,
    }
    if snapshot.start is not None:
        reply["start"] = snapshot.start
    return reply


def _pty_list(terminal: TerminalBackend) -> dict[str, Any]:
    """The live ptys, so a client restoring its tabs knows which still run."""
    return {
        "ptys": [
            {
                "pty_id": info.pty_id,
                "cwd": info.cwd,
                "cols": info.cols,
                "rows": info.rows,
                "created_at": info.created_at,
            }
            for info in terminal.list_ptys()
        ]
    }
