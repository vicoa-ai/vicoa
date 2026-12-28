"""Reading and changing an agent's memory (`agent_memories`).

None of these commit, and none check who is asking: the caller has already
resolved the agent for its user.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from shared import memory_document

from .agent_chat_models import AgentMemory, AgentMemoryRevision

#: Older versions are dropped as new ones come.
KEPT_REVISIONS = 50


class StaleMemoryEdit(Exception):
    """The version this edit started from is no longer kept."""


@dataclass(frozen=True)
class MemoryAuthor:
    """A person editing it in the app, or an agent from one of its sessions."""

    user_id: UUID | None = None
    session_id: UUID | None = None


@dataclass(frozen=True)
class MemoryChange:
    content: str
    revision: int
    #: The one line added or dropped, when it was one.
    line: str | None = None
    #: False when the document already said so.
    changed: bool = True


def read_memory(db: Session, agent_profile_id: UUID) -> AgentMemory | None:
    return db.get(AgentMemory, agent_profile_id)


def memories_of(
    db: Session, agent_profile_ids: Sequence[UUID]
) -> dict[UUID, AgentMemory]:
    if not agent_profile_ids:
        return {}
    rows = db.scalars(
        select(AgentMemory).where(AgentMemory.agent_profile_id.in_(agent_profile_ids))
    )
    return {row.agent_profile_id: row for row in rows}


def _locked(db: Session, agent_profile_id: UUID) -> AgentMemory:
    """The memory row, made if need be, held until the transaction ends: every
    edit reads the document and writes it back."""
    db.execute(
        insert(AgentMemory)
        .values(agent_profile_id=agent_profile_id, content="", revision=0)
        .on_conflict_do_nothing()
    )
    return db.scalars(
        select(AgentMemory)
        .where(AgentMemory.agent_profile_id == agent_profile_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).one()


def _write(
    db: Session,
    memory: AgentMemory,
    content: str,
    *,
    action: str,
    author: MemoryAuthor,
    line: str | None = None,
) -> MemoryChange:
    if content == memory.content:
        return MemoryChange(content, memory.revision, line, changed=False)
    memory.content = content
    memory.revision += 1
    db.add(
        AgentMemoryRevision(
            agent_profile_id=memory.agent_profile_id,
            revision=memory.revision,
            content=content,
            action=action,
            line=line,
            author_user_id=author.user_id,
            agent_instance_id=author.session_id,
        )
    )
    db.execute(
        delete(AgentMemoryRevision).where(
            AgentMemoryRevision.agent_profile_id == memory.agent_profile_id,
            AgentMemoryRevision.revision <= memory.revision - KEPT_REVISIONS,
        )
    )
    db.flush()
    return MemoryChange(content, memory.revision, line)


def remember(
    db: Session,
    agent_profile_id: UUID,
    note: str,
    *,
    author: MemoryAuthor,
    section: str | None = None,
) -> MemoryChange:
    memory = _locked(db, agent_profile_id)
    content = memory_document.add_line(memory.content, note, section)
    return _write(
        db,
        memory,
        content,
        action="remember",
        author=author,
        line=memory_document.note_text(note),
    )


def forget(
    db: Session, agent_profile_id: UUID, note: str, *, author: MemoryAuthor
) -> MemoryChange:
    memory = _locked(db, agent_profile_id)
    content, dropped = memory_document.remove_line(memory.content, note)
    return _write(db, memory, content, action="forget", author=author, line=dropped)


def edit(
    db: Session,
    agent_profile_id: UUID,
    content: str,
    *,
    author: MemoryAuthor,
    base_revision: int | None = None,
) -> MemoryChange:
    """Replace the document. With `base_revision`, the version the text was
    written from, lines changed since then are kept."""
    memory = _locked(db, agent_profile_id)
    edited = memory_document.tidy(content)
    if base_revision is not None and base_revision != memory.revision:
        base = content_at(db, agent_profile_id, base_revision)
        if base is None:
            raise StaleMemoryEdit()
        edited = memory_document.merge(base, memory.content, edited)
    return _write(
        db,
        memory,
        memory_document.check_size(edited),
        action="edit",
        author=author,
    )


def restore(
    db: Session, agent_profile_id: UUID, revision: int, *, author: MemoryAuthor
) -> MemoryChange | None:
    """None when that version isn't kept any more."""
    memory = _locked(db, agent_profile_id)
    content = content_at(db, agent_profile_id, revision)
    if content is None:
        return None
    return _write(db, memory, content, action="restore", author=author)


def content_at(db: Session, agent_profile_id: UUID, revision: int) -> str | None:
    if revision == 0:
        return ""
    return db.scalar(
        select(AgentMemoryRevision.content).where(
            AgentMemoryRevision.agent_profile_id == agent_profile_id,
            AgentMemoryRevision.revision == revision,
        )
    )


def list_revisions(db: Session, agent_profile_id: UUID) -> list[AgentMemoryRevision]:
    """Newest first."""
    return list(
        db.scalars(
            select(AgentMemoryRevision)
            .where(AgentMemoryRevision.agent_profile_id == agent_profile_id)
            .order_by(AgentMemoryRevision.revision.desc())
        )
    )
