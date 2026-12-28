"""Lines in a session that its agent's runner didn't write."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, Message
from shared.websocket.connection_manager import connection_manager
from shared.websocket.envelope import build_instance_update, build_new_message_update
from shared.websocket.in_tx import after_commit
from shared.websocket.protocol import watcher_room

#: A turn is running, or is about to.
AT_WORK = (AgentStatus.ACTIVE, AgentStatus.STARTING)


def write_line(
    db: Session,
    session: AgentInstance,
    content: str,
    metadata: dict | None,
    *,
    message_id: UUID | None = None,
    created_at: datetime | None = None,
) -> None:
    """Straight to the table: the usual path also moves the session's read marker
    and status, which belong to the runner."""
    message = Message(
        id=message_id or uuid4(),
        agent_instance_id=session.id,
        sender_type=SenderType.AGENT,
        content=content,
        requires_user_input=False,
        message_metadata=metadata,
        created_at=created_at or datetime.now(timezone.utc),
    )
    db.add(message)
    db.flush()
    db.refresh(message)
    payload = build_new_message_update(message)
    user_id = str(session.user_id)
    rooms = [f"user:{user_id}:user-scoped", watcher_room(str(session.id))]
    after_commit(
        db, lambda: connection_manager.broadcast_update(user_id, payload, rooms)
    )


def write_line_after_last(
    db: Session, session: AgentInstance, content: str, metadata: dict | None
) -> None:
    """For what goes on while nobody is there: dated with the last thing said, so
    the session doesn't move up in the lists as if someone had written in it."""
    last = (
        None
        if session.status in AT_WORK
        else db.scalar(
            select(Message.created_at)
            .where(Message.agent_instance_id == session.id)
            .order_by(Message.created_at.desc())
            .limit(1)
        )
    )
    write_line(
        db,
        session,
        content,
        metadata,
        created_at=last.replace(tzinfo=timezone.utc) + timedelta(milliseconds=1)
        if last is not None
        else None,
    )


def announce_session(db: Session, session: AgentInstance) -> None:
    """Tell every open client of a change to the session's own row."""
    payload = build_instance_update(session)
    user_id = str(session.user_id)
    rooms = [
        f"user:{user_id}:user-scoped",
        f"user:{user_id}:session:{session.id}",
        watcher_room(str(session.id)),
    ]
    after_commit(
        db, lambda: connection_manager.broadcast_update(user_id, payload, rooms)
    )
