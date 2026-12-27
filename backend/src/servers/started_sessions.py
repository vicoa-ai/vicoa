"""The sessions one session started, and what it is still owed about each.

A starter waits on a session from the moment it writes to it until that
session writes back, or ends a turn without having written. Its runner keeps
that up to date from live frames (``vicoa/started_session_watcher.py``); this is
where it starts from, and what the server decides notifications by.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import NamedTuple
from uuid import UUID

from sqlalchemy import func, select, true
from sqlalchemy.orm import Session, joinedload

from protocol.session_messages import (
    ANSWERS,
    FROM_SESSION_ID,
    SESSION_EVENT,
    WAIT_ENDING_EVENTS,
)
from protocol.started_sessions import STARTED_BY_SESSION_ID
from servers.presence import presence
from shared.database.agent_instances import stopped_with_starter_at
from shared.database.enums import AgentStatus, SenderType
from shared.database.liveness import LiveState
from shared.database.models import AgentInstance, MachineSpawnRequest, Message
from shared.database.session_messages import written_by_a_session
from shared.websocket.connection_manager import MAX_WATCHES_PER_CONNECTION

#: A starter's runner can watch no more than this.
MAX_STARTED_SESSIONS = MAX_WATCHES_PER_CONNECTION


@dataclass(frozen=True)
class StartedSession:
    session: AgentInstance
    live_state: LiveState
    #: When the starter last wrote to it, its launch prompt included.
    asked_at: datetime | None
    #: When it last wrote to the starter.
    reported_at: datetime | None
    #: When the starter was last told that a turn of it had ended or failed.
    told_at: datetime | None

    @property
    def is_awaited(self) -> bool:
        if self.asked_at is None:
            return False
        settled = (
            self.reported_at,
            self.told_at,
            stopped_with_starter_at(self.session),
        )
        return all(at is None or at < self.asked_at for at in settled)


def started_sessions(db: Session, starter: AgentInstance) -> list[StartedSession]:
    sessions = (
        db.query(AgentInstance)
        .options(joinedload(AgentInstance.machine))
        .filter(
            AgentInstance.user_id == starter.user_id,
            AgentInstance.status != AgentStatus.DELETED,
            AgentInstance.started_at >= starter.started_at,
            AgentInstance.instance_metadata[STARTED_BY_SESSION_ID].astext
            == str(starter.id),
        )
        .order_by(AgentInstance.started_at.desc())
        .limit(MAX_STARTED_SESSIONS)
        .all()
    )
    if not sessions:
        return []
    ids = [session.id for session in sessions]
    asked = {
        **_launched_at(db, starter, sessions),
        **_written_to_at(db, starter.id, ids),
    }
    heard = _heard_at(db, starter.id, ids)
    return [
        StartedSession(
            session=session,
            live_state=presence.live_state_for(
                session, session.machine.last_heartbeat_at if session.machine else None
            ),
            asked_at=asked.get(session.id),
            reported_at=heard.get(session.id, _NOTHING_HEARD).reported_at,
            told_at=heard.get(session.id, _NOTHING_HEARD).told_at,
        )
        for session in sessions
    ]


def _launched_at(
    db: Session, starter: AgentInstance, sessions: list[AgentInstance]
) -> dict[UUID, datetime]:
    """From the spawn request: the prompt's own message may not exist yet, or
    ever, if the start failed."""
    rows = db.execute(
        select(
            MachineSpawnRequest.agent_instance_id, MachineSpawnRequest.created_at
        ).where(
            MachineSpawnRequest.requested_by_user_id == starter.user_id,
            # The table is only indexed by machine.
            MachineSpawnRequest.machine_id.in_({s.machine_id for s in sessions}),
            MachineSpawnRequest.agent_instance_id.in_([s.id for s in sessions]),
            MachineSpawnRequest.request_metadata["prompt"].astext.isnot(None),
        )
    )
    return {id_: created_at for id_, created_at in rows if id_ is not None}


def _written_to_at(
    db: Session, starter_id: UUID, ids: list[UUID]
) -> dict[UUID, datetime]:
    rows = db.execute(
        select(Message.agent_instance_id, func.max(Message.created_at))
        .where(
            Message.agent_instance_id.in_(ids),
            Message.sender_type == SenderType.USER,
            written_by_a_session(),
            Message.message_metadata[FROM_SESSION_ID].astext == str(starter_id),
            Message.message_metadata[ANSWERS].astext.is_(None),
        )
        .group_by(Message.agent_instance_id)
    )
    return {id_: written_at for id_, written_at in rows}


class _Heard(NamedTuple):
    reported_at: datetime | None
    told_at: datetime | None


_NOTHING_HEARD = _Heard(None, None)


def _heard_at(db: Session, starter_id: UUID, ids: list[UUID]) -> dict[UUID, _Heard]:
    sender = Message.message_metadata[FROM_SESSION_ID].astext
    event = Message.message_metadata[SESSION_EVENT].astext
    rows = db.execute(
        select(
            sender,
            func.max(Message.created_at).filter(event.is_(None)),
            func.max(Message.created_at).filter(event.in_(WAIT_ENDING_EVENTS)),
        )
        .where(
            Message.agent_instance_id == starter_id,
            Message.sender_type == SenderType.USER,
            written_by_a_session(),
            sender.in_([str(id_) for id_ in ids]),
        )
        .group_by(sender)
    )
    return {UUID(raw_id): _Heard(reported, told) for raw_id, reported, told in rows}


def last_agent_messages(db: Session, ids: list[UUID]) -> dict[UUID, Message]:
    session = select(AgentInstance.id).where(AgentInstance.id.in_(ids)).subquery()
    newest = (
        select(Message.id)
        .where(
            Message.agent_instance_id == session.c.id,
            Message.sender_type == SenderType.AGENT,
        )
        .order_by(Message.created_at.desc(), Message.id.desc())
        .limit(1)
        .lateral()
    )
    messages = db.scalars(
        select(Message).where(
            Message.id.in_(
                select(newest.c.id).select_from(session).join(newest, true())
            )
        )
    )
    return {message.agent_instance_id: message for message in messages}
