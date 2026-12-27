"""Runs: a session nobody started, plus every session below it.

The only link is ``started_by_session_id`` in ``instance_metadata``
(``protocol/started_sessions.py``). A started session is always newer than its
starter, so everything below a session started after it did.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy.orm import Session

from protocol.started_sessions import STARTED_BY_SESSION_ID

from .enums import AgentStatus
from .liveness import LiveState, compute_live_state
from .models import AgentInstance, Machine

#: Deeper than any real chain: only a loop in the data gets here.
_MAX_DEPTH = 100


@dataclass(frozen=True)
class RunMember:
    """What a run's bookkeeping needs of a session, without loading its row."""

    id: UUID
    status: AgentStatus
    live_state: LiveState

    @property
    def is_running(self) -> bool:
        return self.status in (AgentStatus.STARTING, AgentStatus.ACTIVE) and (
            self.live_state not in (LiveState.MACHINE_OFFLINE, LiveState.AGENT_STOPPED)
        )


def started_by(instance: AgentInstance) -> UUID | None:
    metadata = instance.instance_metadata
    raw = metadata.get(STARTED_BY_SESSION_ID) if isinstance(metadata, dict) else None
    try:
        return UUID(raw) if isinstance(raw, str) else None
    except ValueError:
        return None


def starter_of(db: Session, session: AgentInstance) -> AgentInstance | None:
    starter_id = started_by(session)
    if starter_id is None:
        return None
    return (
        db.query(AgentInstance)
        .filter(
            AgentInstance.id == starter_id,
            AgentInstance.user_id == session.user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
        .first()
    )


def run_root(db: Session, session: AgentInstance) -> AgentInstance:
    """Archived and deleted sessions still link the ones below them."""
    top = session
    for _ in range(_MAX_DEPTH):
        starter_id = started_by(top)
        starter = (
            db.query(AgentInstance)
            .filter(
                AgentInstance.id == starter_id,
                AgentInstance.user_id == session.user_id,
            )
            .first()
            if starter_id is not None
            else None
        )
        if starter is None:
            break
        top = starter
    return top


def sessions_below(db: Session, session: AgentInstance) -> list[RunMember]:
    rows = (
        db.query(
            AgentInstance.id,
            AgentInstance.instance_metadata[STARTED_BY_SESSION_ID].astext,
            AgentInstance.status,
            AgentInstance.last_heartbeat_at,
            AgentInstance.machine_id,
            AgentInstance.started_at,
            Machine.last_heartbeat_at,
        )
        .outerjoin(Machine, Machine.id == AgentInstance.machine_id)
        .filter(
            AgentInstance.user_id == session.user_id,
            AgentInstance.started_at >= session.started_at,
            AgentInstance.instance_metadata[STARTED_BY_SESSION_ID].astext.isnot(None),
        )
        .order_by(AgentInstance.started_at, AgentInstance.id)
        .all()
    )
    children: dict[str, list[RunMember]] = defaultdict(list)
    for id_, starter_id, status, heartbeat, machine_id, started_at, machine_hb in rows:
        live_state = compute_live_state(
            status=status,
            instance_last_heartbeat_at=heartbeat,
            machine_id=machine_id,
            machine_last_heartbeat_at=machine_hb,
            started_at=started_at,
        )
        children[starter_id].append(RunMember(id_, status, live_state))

    below: list[RunMember] = []
    seen = {session.id}
    level = [session.id]
    while level:
        found = [
            member
            for starter_id in level
            for member in children.get(str(starter_id), ())
            if member.id not in seen
        ]
        seen.update(member.id for member in found)
        below.extend(m for m in found if m.status != AgentStatus.DELETED)
        level = [member.id for member in found]
    return below


def lock_run(db: Session, starter: AgentInstance) -> AgentInstance:
    """So that two sessions starting at once can't both take the run's last free
    place."""
    root = run_root(db, starter)
    return (
        db.query(AgentInstance)
        .filter(AgentInstance.id == root.id)
        .with_for_update()
        .populate_existing()
        .one()
    )


def running_count(db: Session, root: AgentInstance) -> int:
    return sum(member.is_running for member in sessions_below(db, root))
