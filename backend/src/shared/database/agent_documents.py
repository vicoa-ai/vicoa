"""The two documents an agent has: its instructions, which its owner sets, and its
memory, which it keeps itself. Both can be changed by either, and every change
is a version.

Nothing here commits, and nothing checks who is asking: the caller has already
resolved the agent for its user, and whether they may change it.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Generic, TypeVar
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from protocol.agent_chat import AGENT_INSTRUCTIONS, AGENT_MEMORY
from shared import agent_document
from shared.agent_document import LineRefused

from .agent_chat_models import (
    AgentInstructionsRevision,
    AgentMemory,
    AgentMemoryRevision,
)
from .agent_profile_models import AgentProfile

#: Older versions are dropped as new ones come.
KEPT_REVISIONS = 50


class StaleEdit(Exception):
    """The version this edit started from is no longer kept."""


class DocumentFull(LineRefused):
    """It would be longer than there is room for."""


@dataclass(frozen=True)
class DocumentAuthor:
    """A person editing it in the app, or an agent from one of its sessions."""

    user_id: UUID | None = None
    session_id: UUID | None = None


@dataclass(frozen=True)
class DocumentState:
    content: str = ""
    #: Counts up with every change; the number of the newest version.
    revision: int = 0


@dataclass(frozen=True)
class DocumentChange:
    content: str
    revision: int
    #: The one line added or dropped, when it was one.
    line: str | None = None
    #: False when the document already said so.
    changed: bool = True


#: The row a document is in.
Holder = TypeVar("Holder", AgentMemory, AgentProfile)


class AgentDocument(ABC, Generic[Holder]):
    #: As it is called in a sentence.
    name: str
    max_chars: int
    #: The key in `message_metadata` of the line that tells of a change.
    message_key: str
    _revisions: type[AgentMemoryRevision] | type[AgentInstructionsRevision]

    @abstractmethod
    def _locked(self, db: Session, agent_profile_id: UUID) -> Holder:
        """The row the document is in, held until the transaction ends: every edit
        reads the document and writes it back."""

    @abstractmethod
    def _state(self, holder: Holder) -> DocumentState: ...

    @abstractmethod
    def _store(self, holder: Holder, state: DocumentState) -> None: ...

    @abstractmethod
    def read(self, db: Session, agent_profile_id: UUID) -> DocumentState: ...

    @abstractmethod
    def _with_line(self, content: str, note: str, section: str | None) -> str: ...

    @abstractmethod
    def _without_line(self, content: str, note: str) -> tuple[str, str]: ...

    def add_line(
        self,
        db: Session,
        agent_profile_id: UUID,
        note: str,
        *,
        author: DocumentAuthor,
        section: str | None = None,
    ) -> DocumentChange:
        holder = self._locked(db, agent_profile_id)
        return self._write(
            db,
            agent_profile_id,
            holder,
            self._with_line(self._state(holder).content, note, section),
            action="remember",
            author=author,
            line=agent_document.note_text(note),
        )

    def drop_line(
        self, db: Session, agent_profile_id: UUID, note: str, *, author: DocumentAuthor
    ) -> DocumentChange:
        holder = self._locked(db, agent_profile_id)
        content, dropped = self._without_line(self._state(holder).content, note)
        return self._write(
            db,
            agent_profile_id,
            holder,
            content,
            action="forget",
            author=author,
            line=dropped,
        )

    def edit(
        self,
        db: Session,
        agent_profile_id: UUID,
        content: str,
        *,
        author: DocumentAuthor,
        base_revision: int | None = None,
        action: str = "edit",
    ) -> DocumentChange:
        """Replace the document. With `base_revision`, the version the text was
        written from, lines changed since then are kept."""
        holder = self._locked(db, agent_profile_id)
        current = self._state(holder)
        edited = agent_document.tidy(content)
        if base_revision is not None and base_revision != current.revision:
            base = self.content_at(db, agent_profile_id, base_revision)
            if base is None:
                raise StaleEdit()
            edited = agent_document.merge(base, current.content, edited)
        return self._write(
            db, agent_profile_id, holder, edited, action=action, author=author
        )

    def restore(
        self,
        db: Session,
        agent_profile_id: UUID,
        revision: int,
        *,
        author: DocumentAuthor,
    ) -> DocumentChange:
        holder = self._locked(db, agent_profile_id)
        content = self.content_at(db, agent_profile_id, revision)
        if content is None:
            raise StaleEdit()
        return self._write(
            db, agent_profile_id, holder, content, action="restore", author=author
        )

    def _write(
        self,
        db: Session,
        agent_profile_id: UUID,
        holder: Holder,
        content: str,
        *,
        action: str,
        author: DocumentAuthor,
        line: str | None = None,
    ) -> DocumentChange:
        before = self._state(holder)
        if content == before.content:
            return DocumentChange(content, before.revision, line, changed=False)
        if len(content) > self.max_chars:
            raise DocumentFull(
                f"There is room for {self.max_chars} characters. Merge or remove "
                "lines first."
            )
        revision = before.revision + 1
        self._store(holder, DocumentState(content, revision))
        kept = self._revisions
        db.add(
            kept(
                agent_profile_id=agent_profile_id,
                revision=revision,
                content=content,
                action=action,
                line=line,
                author_user_id=author.user_id,
                agent_instance_id=author.session_id,
            )
        )
        db.execute(
            delete(kept).where(
                kept.agent_profile_id == agent_profile_id,
                kept.revision <= revision - KEPT_REVISIONS,
            )
        )
        db.flush()
        return DocumentChange(content, revision, line)

    def content_at(
        self, db: Session, agent_profile_id: UUID, revision: int
    ) -> str | None:
        """None when that version isn't kept any more."""
        if revision == 0:
            return ""
        return db.scalar(
            select(self._revisions.content).where(
                self._revisions.agent_profile_id == agent_profile_id,
                self._revisions.revision == revision,
            )
        )

    def session_of(
        self, db: Session, agent_profile_id: UUID, revision: int
    ) -> UUID | None:
        """The session the agent made that version from, if it did."""
        return db.scalar(
            select(self._revisions.agent_instance_id).where(
                self._revisions.agent_profile_id == agent_profile_id,
                self._revisions.revision == revision,
            )
        )

    def updated_at(self, db: Session, agent_profile_id: UUID) -> datetime | None:
        return db.scalar(
            select(self._revisions.created_at)
            .where(self._revisions.agent_profile_id == agent_profile_id)
            .order_by(self._revisions.revision.desc())
            .limit(1)
        )

    def revisions(
        self, db: Session, agent_profile_id: UUID
    ) -> Sequence[AgentMemoryRevision | AgentInstructionsRevision]:
        """Newest first."""
        return db.scalars(
            select(self._revisions)
            .where(self._revisions.agent_profile_id == agent_profile_id)
            .order_by(self._revisions.revision.desc())
        ).all()


class _Memory(AgentDocument[AgentMemory]):
    name = "memory"
    # Part of what the agent is told in every session, so it has to stay small:
    # around 2,000 tokens.
    max_chars = 8_000
    message_key = AGENT_MEMORY
    _revisions = AgentMemoryRevision

    def _locked(self, db: Session, agent_profile_id: UUID) -> AgentMemory:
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

    def _state(self, holder: AgentMemory) -> DocumentState:
        return DocumentState(holder.content, holder.revision)

    def _store(self, holder: AgentMemory, state: DocumentState) -> None:
        holder.content = state.content
        holder.revision = state.revision

    def read(self, db: Session, agent_profile_id: UUID) -> DocumentState:
        holder = db.get(AgentMemory, agent_profile_id)
        return self._state(holder) if holder is not None else DocumentState()

    def _with_line(self, content: str, note: str, section: str | None) -> str:
        return agent_document.add_line(content, note, section)

    def _without_line(self, content: str, note: str) -> tuple[str, str]:
        return agent_document.remove_line(content, note)


class _Instructions(AgentDocument[AgentProfile]):
    name = "instructions"
    max_chars = 40_000
    message_key = AGENT_INSTRUCTIONS
    _revisions = AgentInstructionsRevision

    def _locked(self, db: Session, agent_profile_id: UUID) -> AgentProfile:
        db.flush()
        return db.scalars(
            select(AgentProfile)
            .where(AgentProfile.id == agent_profile_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).one()

    def _state(self, holder: AgentProfile) -> DocumentState:
        return DocumentState(holder.system_prompt or "", holder.instructions_revision)

    def _store(self, holder: AgentProfile, state: DocumentState) -> None:
        holder.system_prompt = state.content or None
        holder.instructions_revision = state.revision

    def read(self, db: Session, agent_profile_id: UUID) -> DocumentState:
        holder = db.get(AgentProfile, agent_profile_id)
        return self._state(holder) if holder is not None else DocumentState()

    # An owner's text is mostly prose: a line goes after all of it, and only a
    # list item can be dropped by a part of it.
    def _with_line(self, content: str, note: str, section: str | None) -> str:
        return agent_document.add_line(content, note, section, at_end=True)

    def _without_line(self, content: str, note: str) -> tuple[str, str]:
        return agent_document.remove_line(content, note, bullets_only=True)


MEMORY = _Memory()
INSTRUCTIONS = _Instructions()


def memory_lines(db: Session, agent_profile_ids: Sequence[UUID]) -> dict[UUID, int]:
    if not agent_profile_ids:
        return {}
    rows = db.execute(
        select(AgentMemory.agent_profile_id, AgentMemory.content).where(
            AgentMemory.agent_profile_id.in_(agent_profile_ids)
        )
    )
    return {
        profile_id: agent_document.note_count(content) for profile_id, content in rows
    }
