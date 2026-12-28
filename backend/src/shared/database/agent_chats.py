"""The standing chat a person has with an agent (`agent_chats`).

Nothing here commits, and the caller has already checked that the person may
run the agent (`usable_profile_filter`).
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from protocol.agent_chat import AGENT_HOMES

from .agent_chat_models import AgentChat, AgentMemory
from .agent_documents import INSTRUCTIONS, MEMORY, AgentDocument
from .agent_profile_models import AgentProfile
from .automation_models import Automation
from .enums import AgentStatus
from .models import AgentInstance

_HOME_NAME_MAX = 40
#: No version of an agent's instructions has this number.
_NOT_TOLD = -1
_HOME_PATH = re.compile(r"(?:^|/)vicoa/agents/(?P<name>[^/]+)(?:/|$)")


def agent_home(home_name: str) -> str:
    return f"{AGENT_HOMES}/{home_name}"


def home_name_in(path: str | None, home_dir: str | None = None) -> str | None:
    """The agent folder `path` is, or is inside of; None for any other folder."""
    if not path:
        return None
    folder = path.replace("\\", "/")
    if home_dir:
        home = home_dir.replace("\\", "/").rstrip("/")
        if folder.startswith(f"{home}/"):
            folder = f"~{folder[len(home) :]}"
    elif not folder.startswith("~"):
        # Without a home folder to compare with, an absolute path can only be
        # told by its shape.
        match = _HOME_PATH.search(folder)
        return match["name"] if match else None
    prefix = f"{AGENT_HOMES}/"
    if not folder.startswith(prefix):
        return None
    return folder[len(prefix) :].split("/", 1)[0] or None


def _slug(name: str) -> str:
    ascii_name = (
        unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii")
    )
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_name.lower()).strip("-")
    return slug[:_HOME_NAME_MAX].strip("-") or "agent"


def find_chat(db: Session, user_id: UUID, agent_profile_id: UUID) -> AgentChat | None:
    return db.get(AgentChat, (user_id, agent_profile_id))


def agent_of_home(
    db: Session, user_id: UUID, path: str | None, home_dir: str | None
) -> UUID | None:
    """The agent whose own folder a session runs in."""
    home_name = home_name_in(path, home_dir)
    if home_name is None:
        return None
    return db.scalar(
        select(AgentChat.agent_profile_id).where(
            AgentChat.user_id == user_id, AgentChat.home_name == home_name
        )
    )


def ensure_chat(db: Session, user_id: UUID, profile: AgentProfile) -> AgentChat:
    """The person's chat row with this agent, made on first use."""
    slug = _slug(profile.name)
    attempt = 1
    while True:
        existing = find_chat(db, user_id, profile.id)
        if existing is not None:
            return existing
        now = datetime.now(timezone.utc)
        # Taken by another agent of theirs, or by this one in a request that ran
        # at the same time: either way, look again.
        db.execute(
            insert(AgentChat)
            .values(
                user_id=user_id,
                agent_profile_id=profile.id,
                home_name=slug if attempt == 1 else f"{slug}-{attempt}",
                created_at=now,
                updated_at=now,
            )
            .on_conflict_do_nothing()
        )
        attempt += 1


def chats_of(
    db: Session, user_id: UUID, agent_profile_ids: Iterable[UUID]
) -> dict[UUID, AgentChat]:
    wanted = list(agent_profile_ids)
    if not wanted:
        return {}
    rows = db.scalars(
        select(AgentChat).where(
            AgentChat.user_id == user_id, AgentChat.agent_profile_id.in_(wanted)
        )
    )
    return {row.agent_profile_id: row for row in rows}


def chat_of_session(db: Session, user_id: UUID, session_id: UUID) -> AgentChat | None:
    """The chat this session is, or None for any other session."""
    return db.scalars(
        select(AgentChat).where(
            AgentChat.user_id == user_id, AgentChat.agent_instance_id == session_id
        )
    ).first()


def chat_session(db: Session, chat: AgentChat) -> AgentInstance | None:
    """The chat's session, unless it was deleted or never came up."""
    if chat.agent_instance_id is None:
        return None
    return db.scalars(
        select(AgentInstance).where(
            AgentInstance.id == chat.agent_instance_id,
            AgentInstance.user_id == chat.user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
    ).first()


@dataclass(frozen=True)
class ChatNews:
    """What changed since a chat's agent was last told."""

    instructions: bool = False
    #: The version of its memory it knows, when that is all that changed: its
    #: instructions come with the whole memory.
    memory_since: int | None = None


def take_chat_news(db: Session, user_id: UUID, session_id: UUID) -> ChatNews:
    """For a session that is an agent's chat. It counts as told from here on."""
    row = db.execute(
        select(
            AgentChat,
            AgentProfile.instructions_revision,
            func.coalesce(AgentMemory.revision, 0),
        )
        .join(AgentProfile, AgentProfile.id == AgentChat.agent_profile_id)
        .outerjoin(
            AgentMemory, AgentMemory.agent_profile_id == AgentChat.agent_profile_id
        )
        .where(AgentChat.user_id == user_id, AgentChat.agent_instance_id == session_id)
    ).first()
    if row is None:
        return ChatNews()
    chat, instructions, memory = row
    known = chat.memory_told
    news = ChatNews(
        instructions=chat.instructions_told != instructions,
        memory_since=known
        if chat.instructions_told == instructions and known != memory
        else None,
    )
    chat.instructions_told = instructions
    chat.memory_told = memory
    return news


def tell_chats_again(db: Session, agent_profile_id: UUID) -> None:
    """Something the agent is told beside its instructions changed: the person's
    next message brings all of it."""
    db.execute(
        update(AgentChat)
        .where(AgentChat.agent_profile_id == agent_profile_id)
        .values(instructions_told=_NOT_TOLD)
    )


def knows_own_change(chat: AgentChat, document: AgentDocument, revision: int) -> None:
    """The chat's agent made this version itself. If it hadn't been told of the
    one before, the person's next message still brings both."""
    if document is INSTRUCTIONS and chat.instructions_told == revision - 1:
        chat.instructions_told = revision
    elif document is MEMORY and chat.memory_told == revision - 1:
        chat.memory_told = revision


def live_chat_sessions(
    db: Session, chats: Iterable[AgentChat]
) -> dict[UUID, AgentInstance]:
    """Each chat's session by agent, for the chats that have one."""
    by_session = {
        chat.agent_instance_id: chat
        for chat in chats
        if chat.agent_instance_id is not None
    }
    if not by_session:
        return {}
    rows = db.scalars(
        select(AgentInstance).where(
            AgentInstance.id.in_(by_session),
            AgentInstance.status != AgentStatus.DELETED,
        )
    )
    return {
        by_session[row.id].agent_profile_id: row
        for row in rows
        if row.user_id == by_session[row.id].user_id
    }


def is_paused(db: Session, user_id: UUID, agent_profile_id: UUID) -> bool:
    chat = find_chat(db, user_id, agent_profile_id)
    return chat is not None and chat.paused_at is not None


def paused_agent_of_automation(db: Session, automation: Automation) -> str | None:
    """The name of the paused agent this automation belongs to, if it is one's:
    it runs as the agent, or in the agent's chat."""
    owned = [AgentChat.agent_instance_id == automation.agent_instance_id]
    if automation.agent_profile_id is not None:
        owned = [AgentChat.agent_profile_id == automation.agent_profile_id]
    elif automation.agent_instance_id is None:
        return None
    return db.scalar(
        select(AgentProfile.name)
        .join(AgentChat, AgentChat.agent_profile_id == AgentProfile.id)
        .where(
            AgentChat.user_id == automation.user_id,
            AgentChat.paused_at.is_not(None),
            or_(*owned),
        )
        .limit(1)
    )
