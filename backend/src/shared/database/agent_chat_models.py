"""What makes a saved agent someone you keep talking to: its chat, its memory, and
the versions of its instructions.

An agent (`agent_profiles`) is still only a preset; these tables hang off it.

* `agent_chats` is per person: a team's agent has one chat with each member, and
  one member pausing it doesn't pause it for the others.
* `agent_memories` is per agent: everyone who runs a team's agent runs it with
  the same memory.
* `agent_chat_tidy_ups` is per chat: what of it went into the memory.
"""

from datetime import datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID
from sqlalchemy.orm import Mapped, mapped_column

from .models import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class AgentChat(Base):
    """One person's standing chat with one agent."""

    __tablename__ = "agent_chats"
    __table_args__ = (
        Index("uq_agent_chats_user_home", "user_id", "home_name", unique=True),
        Index("ix_agent_chats_agent_profile", "agent_profile_id"),
        Index("ix_agent_chats_agent_instance", "agent_instance_id"),
    )

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        type_=PostgresUUID(as_uuid=True),
        primary_key=True,
    )
    agent_profile_id: Mapped[UUID] = mapped_column(
        ForeignKey("agent_profiles.id", ondelete="CASCADE"),
        type_=PostgresUUID(as_uuid=True),
        primary_key=True,
    )
    # The session that is the chat, the newest of them. NULL until the first
    # message. No foreign
    # key: it is set as soon as the computer has named the new session, which is
    # before the session's own row exists.
    agent_instance_id: Mapped[UUID | None] = mapped_column(
        PostgresUUID(as_uuid=True), default=None
    )
    # The agent's folder under `~/vicoa/agents`. Fixed once chosen: the agent's
    # own conversation is stored per folder, so renaming the agent must not
    # move it.
    home_name: Mapped[str] = mapped_column(String(64))
    # Set ⇒ paused: its automations skip their runs and its tasks wait.
    paused_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    # The version of its instructions the agent has in this chat. When there is a
    # newer one, the person's next message brings it.
    instructions_told: Mapped[int] = mapped_column(
        Integer, default=0, server_default=text("0")
    )
    # The same for its memory, of which the message brings only what changed.
    memory_told: Mapped[int] = mapped_column(
        Integer, default=0, server_default=text("0")
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class AgentChatTidyUp(Base):
    """How far an agent's chat has been gone through for its memory.

    One per chat, the ones a new chat replaced included until all of them is read.
    """

    __tablename__ = "agent_chat_tidy_ups"
    __table_args__ = (
        Index("ix_agent_chat_tidy_ups_agent_profile", "agent_profile_id"),
        Index("ix_agent_chat_tidy_ups_user", "user_id"),
    )

    agent_instance_id: Mapped[UUID] = mapped_column(
        ForeignKey("agent_instances.id", ondelete="CASCADE"),
        type_=PostgresUUID(as_uuid=True),
        primary_key=True,
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), type_=PostgresUUID(as_uuid=True)
    )
    agent_profile_id: Mapped[UUID] = mapped_column(
        ForeignKey("agent_profiles.id", ondelete="CASCADE"),
        type_=PostgresUUID(as_uuid=True),
    )
    # `created_at` of the last message that was read, without a time zone as there.
    read_until: Mapped[datetime | None] = mapped_column(DateTime, default=None)
    # What the chat has been about up to there.
    title: Mapped[str | None] = mapped_column(String(255), default=None)
    # Set ⇒ a new chat took its place.
    replaced_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    # The name it was given then. A session called anything else was renamed by
    # its user.
    given_name: Mapped[str | None] = mapped_column(String(255), default=None)
    # Set ⇒ being read since then.
    claimed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )
    # In a row; the wait before the next try is until `retry_at`.
    failures: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    retry_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None
    )


class AgentMemory(Base):
    """What an agent keeps between sessions: one Markdown document."""

    __tablename__ = "agent_memories"

    agent_profile_id: Mapped[UUID] = mapped_column(
        ForeignKey("agent_profiles.id", ondelete="CASCADE"),
        type_=PostgresUUID(as_uuid=True),
        primary_key=True,
    )
    content: Mapped[str] = mapped_column(Text, default="", server_default=text("''"))
    # Counts up with every change; the number of the newest revision row.
    revision: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )


class _DocumentRevision:
    """A version of one of an agent's documents, and who made it."""

    id: Mapped[UUID] = mapped_column(
        PostgresUUID(as_uuid=True), primary_key=True, default=uuid4
    )
    agent_profile_id: Mapped[UUID] = mapped_column(
        ForeignKey("agent_profiles.id", ondelete="CASCADE"),
        type_=PostgresUUID(as_uuid=True),
    )
    revision: Mapped[int] = mapped_column(Integer)
    # The whole document as of this revision.
    content: Mapped[str] = mapped_column(Text)
    # `remember` and `forget` are a line added and one dropped, in either document;
    # `tidy` is what was learned from the chat, in the memory.
    action: Mapped[str] = mapped_column(String(16))
    # That line.
    line: Mapped[str | None] = mapped_column(Text, default=None)
    # Exactly one of these is set at write time: a person edited it, or an agent
    # changed it from a session.
    author_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"),
        type_=PostgresUUID(as_uuid=True),
        default=None,
    )
    agent_instance_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("agent_instances.id", ondelete="SET NULL"),
        type_=PostgresUUID(as_uuid=True),
        default=None,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )


class AgentMemoryRevision(_DocumentRevision, Base):
    __tablename__ = "agent_memory_revisions"
    __table_args__ = (
        CheckConstraint(
            "action IN ('remember','forget','edit','restore','tidy')",
            name="ck_agent_memory_revisions_action",
        ),
        Index(
            "uq_agent_memory_revisions_revision",
            "agent_profile_id",
            "revision",
            unique=True,
        ),
        Index("ix_agent_memory_revisions_agent_instance", "agent_instance_id"),
    )


class AgentInstructionsRevision(_DocumentRevision, Base):
    """The document itself is `agent_profiles.system_prompt`."""

    __tablename__ = "agent_instructions_revisions"
    __table_args__ = (
        CheckConstraint(
            "action IN ('remember','forget','edit','restore')",
            name="ck_agent_instructions_revisions_action",
        ),
        Index(
            "uq_agent_instructions_revisions_revision",
            "agent_profile_id",
            "revision",
            unique=True,
        ),
        Index("ix_agent_instructions_revisions_agent_instance", "agent_instance_id"),
    )
