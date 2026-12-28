"""The dashboard's side of an agent's chat and memory.

The router has checked that the caller may run the agent. Everything here that
writes commits.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from protocol.agent_chat import AGENT_MEMORY, AGENT_MEMORY_UNDONE
from shared.database import agent_memory
from shared.database.agent_chat_models import (
    AgentChat,
    AgentMemory,
    AgentMemoryRevision,
)
from shared.database.agent_chats import (
    agent_home,
    chats_of,
    ensure_chat,
    live_chat_sessions,
)
from shared.database.agent_memory import MemoryAuthor, MemoryChange, StaleMemoryEdit
from shared.database.agent_profile_models import AgentProfile
from shared.database.enums import AgentStatus
from shared.database.models import AgentInstance, Message, User
from shared.database.task_dispatch_models import TaskDispatch
from shared.memory_document import line_changes, note_count, note_text

from .queries import archive_and_commit


@dataclass(frozen=True)
class AgentStanding:
    """What the caller has with one agent beyond its settings."""

    chat_session_id: UUID | None = None
    #: None until the agent's folder has a name, at its first chat.
    home: str | None = None
    paused_at: datetime | None = None
    memory_lines: int = 0


def standing_of(
    db: Session, user_id: UUID, profile_ids: Sequence[UUID]
) -> dict[UUID, AgentStanding]:
    chats = chats_of(db, user_id, profile_ids)
    sessions = live_chat_sessions(db, chats.values())
    memories = agent_memory.memories_of(db, profile_ids)
    standing: dict[UUID, AgentStanding] = {}
    for profile_id in profile_ids:
        chat = chats.get(profile_id)
        session = sessions.get(profile_id)
        memory = memories.get(profile_id)
        standing[profile_id] = AgentStanding(
            chat_session_id=session.id if session else None,
            home=agent_home(chat.home_name) if chat else None,
            paused_at=chat.paused_at if chat else None,
            memory_lines=note_count(memory.content) if memory else 0,
        )
    return standing


def set_paused(db: Session, user_id: UUID, profile: AgentProfile, paused: bool) -> None:
    chat = ensure_chat(db, user_id, profile)
    if paused != (chat.paused_at is not None):
        now = datetime.now(timezone.utc)
        chat.paused_at = now if paused else None
        if not paused:
            db.execute(
                update(TaskDispatch)
                .where(
                    TaskDispatch.user_id == user_id,
                    TaskDispatch.agent_profile_id == profile.id,
                    TaskDispatch.state == "queued",
                )
                .values(next_attempt_at=now)
            )
    db.commit()


def chat_sessions(db: Session, agent_profile_id: UUID) -> list[AgentInstance]:
    """Everybody's chat with the agent: a team's has one per person."""
    return list(
        db.scalars(
            select(AgentInstance)
            .join(AgentChat, AgentChat.agent_instance_id == AgentInstance.id)
            .where(
                AgentChat.agent_profile_id == agent_profile_id,
                AgentInstance.user_id == AgentChat.user_id,
                AgentInstance.status != AgentStatus.DELETED,
            )
        )
    )


def close_chats(db: Session, agent_profile_id: UUID) -> list[AgentInstance]:
    """Archive the chats of an agent that is going away; they stay in History."""
    closed = [
        session
        for session in chat_sessions(db, agent_profile_id)
        if session.status != AgentStatus.COMPLETED
    ]
    archive_and_commit(db, closed)
    return closed


# ---------------------------------------------------------------------------
# Memory
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class MemoryVersion:
    revision: int
    action: str
    line: str | None
    created_at: datetime
    #: None when the version before it is no longer kept.
    lines_added: int | None
    lines_removed: int | None
    author: User | None
    #: The session it was made from, when it is one of the caller's own.
    session_id: UUID | None
    session_name: str | None


def read_memory(db: Session, agent_profile_id: UUID) -> AgentMemory | None:
    return agent_memory.read_memory(db, agent_profile_id)


def save_memory(
    db: Session,
    user_id: UUID,
    agent_profile_id: UUID,
    content: str,
    base_revision: int | None,
) -> None:
    agent_memory.edit(
        db,
        agent_profile_id,
        content,
        author=MemoryAuthor(user_id=user_id),
        base_revision=base_revision,
    )
    db.commit()


def restore_memory(
    db: Session, user_id: UUID, agent_profile_id: UUID, revision: int
) -> None:
    author = MemoryAuthor(user_id=user_id)
    if agent_memory.restore(db, agent_profile_id, revision, author=author) is None:
        raise StaleMemoryEdit()
    db.commit()


def undo_memory_change(
    db: Session,
    user_id: UUID,
    agent_profile_id: UUID,
    revision: int,
    announce: Callable[[Message, UUID], None],
) -> MemoryChange:
    """Take back what one version changed and keep what came after it. The line
    in the chat that told of the change says so from now on: `announce` gets it
    and its session's owner, before the commit."""
    before = agent_memory.content_at(db, agent_profile_id, revision - 1)
    if before is None:
        raise StaleMemoryEdit()
    change = agent_memory.edit(
        db,
        agent_profile_id,
        before,
        author=MemoryAuthor(user_id=user_id),
        base_revision=revision,
    )
    for message, owner_id in _lines_telling_of(db, agent_profile_id, revision):
        metadata = message.message_metadata or {}
        message.message_metadata = {
            **metadata,
            AGENT_MEMORY: {**metadata[AGENT_MEMORY], AGENT_MEMORY_UNDONE: True},
        }
        announce(message, owner_id)
    db.commit()
    return change


def _lines_telling_of(
    db: Session, agent_profile_id: UUID, revision: int
) -> list[tuple[Message, UUID]]:
    told = Message.message_metadata[AGENT_MEMORY]
    rows = db.execute(
        select(Message, AgentInstance.user_id)
        .join(AgentInstance, AgentInstance.id == Message.agent_instance_id)
        .join(
            AgentMemoryRevision,
            AgentMemoryRevision.agent_instance_id == Message.agent_instance_id,
        )
        .where(
            AgentMemoryRevision.agent_profile_id == agent_profile_id,
            AgentMemoryRevision.revision == revision,
            told["agent_profile_id"].as_string() == str(agent_profile_id),
            told["revision"].as_integer() == revision,
        )
    )
    return [(message, owner_id) for message, owner_id in rows]


def _only_line(changes: tuple[list[str], list[str]] | None) -> str | None:
    if changes is None:
        return None
    added, removed = changes
    lines = added or removed
    return note_text(lines[0]) if len(lines) == 1 else None


def memory_versions(
    db: Session, user_id: UUID, agent_profile_id: UUID
) -> list[MemoryVersion]:
    """Newest first."""
    revisions = agent_memory.list_revisions(db, agent_profile_id)
    authors = {
        user.id: user
        for user in db.scalars(
            select(User).where(
                User.id.in_({r.author_user_id for r in revisions if r.author_user_id})
            )
        )
    }
    sessions = {
        session_id: name
        for session_id, name in db.execute(
            select(AgentInstance.id, AgentInstance.name).where(
                AgentInstance.id.in_(
                    {r.agent_instance_id for r in revisions if r.agent_instance_id}
                ),
                AgentInstance.user_id == user_id,
                AgentInstance.status != AgentStatus.DELETED,
            )
        )
    }
    contents = {r.revision: r.content for r in revisions} | {0: ""}
    versions: list[MemoryVersion] = []
    for revision in revisions:
        before = contents.get(revision.revision - 1)
        changes = line_changes(before, revision.content) if before is not None else None
        own_session = (
            revision.agent_instance_id
            if revision.agent_instance_id in sessions
            else None
        )
        versions.append(
            MemoryVersion(
                revision=revision.revision,
                action=revision.action,
                line=revision.line or _only_line(changes),
                created_at=revision.created_at,
                lines_added=len(changes[0]) if changes else None,
                lines_removed=len(changes[1]) if changes else None,
                author=authors.get(revision.author_user_id)
                if revision.author_user_id
                else None,
                session_id=own_session,
                session_name=sessions.get(own_session) if own_session else None,
            )
        )
    return versions


def memory_version_content(
    db: Session, agent_profile_id: UUID, revision: int
) -> str | None:
    return agent_memory.content_at(db, agent_profile_id, revision)
