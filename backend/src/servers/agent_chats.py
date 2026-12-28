"""An agent's chat with a person: opening it, putting a new one in its place,
and what the agent's other sessions write into it."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.orm import Session, joinedload

from protocol.agent_chat import AGENT_REPORT
from servers.memory_tidy_up import replaced_chat_title, rename_replaced_chat
from servers.session_lines import AT_WORK, announce_session, write_line
from servers.started_sessions import started_sessions
from shared.access import can_edit_agent
from shared.agent_instructions import agent_instructions, greeting
from shared.agent_profile_resolution import usable_agent
from shared.database.agent_chat_models import AgentChat
from shared.database.agent_chats import (
    agent_home,
    chat_session,
    ensure_chat,
    find_chat,
    knows_own_change,
    take_chat_news,
)
from shared.database.agent_documents import (
    INSTRUCTIONS,
    AgentDocument,
    DocumentChange,
)
from shared.database.agent_profile_models import AgentProfile
from shared.database.automation_models import Automation, AutomationRun
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, Message
from shared.database.session import SessionLocal
from shared.database.session_messages import not_written_by_a_session
from shared.database.task_models import Project
from shared.llms.session_names import generate_conversation_title

#: How long a chat that was just opened may take to show up as a session.
_OPENING = timedelta(minutes=2)

_TITLE_CHARS = 60


class AgentChatRefused(Exception):
    """Why it can't be done, for the person or the agent asking."""


@dataclass(frozen=True)
class ChatOpening:
    """A chat about to get its session, or the one it has."""

    agent_profile_id: str
    #: Set when the chat already has a session: open that one.
    session_id: str | None
    directory: str
    title: str
    system_prompt: str
    greeting: str
    opened_at: datetime


# ---------------------------------------------------------------------------
# Opening
# ---------------------------------------------------------------------------


def open_chat_blocking(
    user_id: UUID, agent_profile_id: UUID, replaces: UUID | None = None
) -> ChatOpening | None:
    """None when the person can't run this agent. `replaces` is the chat to start
    a new one in place of; if that is no longer the chat, the one there opens."""
    with SessionLocal() as db:
        profile = usable_agent(db, user_id, agent_profile_id)
        if profile is None:
            return None
        chat = ensure_chat(db, user_id, profile)
        session = chat_session(db, chat)
        opening = (
            session is None
            and chat.agent_instance_id is not None
            and chat.updated_at > datetime.now(timezone.utc) - _OPENING
            and db.get(AgentInstance, chat.agent_instance_id) is None
        )
        found = ChatOpening(
            agent_profile_id=str(profile.id),
            session_id=(
                str(chat.agent_instance_id)
                if (session is not None and session.id != replaces) or opening
                else None
            ),
            directory=agent_home(chat.home_name),
            title=profile.name,
            system_prompt=agent_instructions(db, user_id, profile, opens_chat=True),
            greeting=greeting(profile),
            opened_at=datetime.now(timezone.utc),
        )
        db.commit()
        return found


@dataclass(frozen=True)
class ReplacedChat:
    session_id: UUID
    #: What it goes by for now.
    name: str
    #: What the person began it with, to find a better name in. None when it has
    #: its name already.
    began_with: str | None


def link_chat_blocking(
    user_id: UUID, opening: ChatOpening, session_id: UUID
) -> ReplacedChat | None:
    """Make the session that just started the person's chat with the agent. Returns
    the chat whose place it took, if it took one's."""
    agent_profile_id = UUID(opening.agent_profile_id)
    with SessionLocal() as db:
        chat = find_chat(db, user_id, agent_profile_id)
        if chat is None:
            return None
        put_away: ReplacedChat | None = None
        replaced = chat_session(db, chat)
        chat.agent_instance_id = session_id
        session = chat_session(db, chat)
        profile = usable_agent(db, user_id, agent_profile_id)
        if session is not None and profile is not None:
            session.agent_profile_id = profile.id
            session.name = profile.name
            db.flush()
            take_chat_news(db, user_id, session.id)
            # The person's message is there by now, and answers this one.
            write_line(
                db, session, opening.greeting, None, created_at=opening.opened_at
            )
            announce_session(db, session)
            if replaced is not None and replaced.id != session.id:
                put_away = _put_away(db, replaced, session, profile)
        db.commit()
        return put_away


def _put_away(
    db: Session, old: AgentInstance, new: AgentInstance, profile: AgentProfile
) -> ReplacedChat:
    """`new` takes the place of `old`, which stays in History. One that is still
    at work, or waits for a session it started, stays open to finish."""
    # Imported here to avoid a circular import at module load.
    from backend.db.queries import _notify_terminate

    unnamed = old.name == profile.name
    began_with = _began_with(db, old) if unnamed else None
    if unnamed:
        old.name = _first_words(began_with) or old.name
    title = replaced_chat_title(
        db, old, profile, given_name=old.name if unnamed else None
    )
    if unnamed and title is not None:
        old.name, began_with = title, None
    db.execute(
        update(Automation)
        .where(
            Automation.user_id == old.user_id,
            Automation.agent_instance_id == old.id,
        )
        .values(agent_instance_id=new.id)
    )
    busy = old.status in AT_WORK or any(
        started.session.status in AT_WORK for started in started_sessions(db, old)
    )
    if not busy and old.status != AgentStatus.COMPLETED:
        old.status = AgentStatus.COMPLETED
        old.ended_at = datetime.now(timezone.utc)
        _notify_terminate(db, old.id)
    db.flush()
    announce_session(db, old)
    return ReplacedChat(old.id, old.name or profile.name, began_with)


def name_replaced_chat_blocking(chat: ReplacedChat) -> None:
    """Asks a model, so not while the person waits for their new chat."""
    title = generate_conversation_title(chat.began_with or "")
    if title is not None:
        rename_replaced_chat(chat.session_id, chat.name, title)


def _began_with(db: Session, session: AgentInstance) -> str | None:
    return db.scalar(
        select(Message.content)
        .where(
            Message.agent_instance_id == session.id,
            Message.sender_type == SenderType.USER,
            not_written_by_a_session(),
        )
        .order_by(Message.created_at)
        .limit(1)
    )


def _first_words(text: str | None) -> str | None:
    """To tell it from the agent's other chats."""
    words = " ".join((text or "").split())
    if len(words) <= _TITLE_CHARS:
        return words or None
    return f"{words[:_TITLE_CHARS].rstrip()}…"


# ---------------------------------------------------------------------------
# What the agent's sessions write
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SessionAgent:
    session: AgentInstance
    profile: AgentProfile
    chat: AgentChat | None

    @property
    def is_chat(self) -> bool:
        return self.chat is not None and self.chat.agent_instance_id == self.session.id


def agent_of_session(db: Session, user_id: UUID, session_id: UUID) -> SessionAgent:
    """The saved agent one of the person's sessions runs as."""
    session = db.scalars(
        select(AgentInstance)
        .options(joinedload(AgentInstance.agent_type))
        .where(
            AgentInstance.id == session_id,
            AgentInstance.user_id == user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
    ).first()
    if session is None:
        raise AgentChatRefused("Session not found")
    profile = (
        usable_agent(db, user_id, session.agent_profile_id)
        if session.agent_profile_id is not None
        else None
    )
    if profile is None:
        raise AgentChatRefused(
            "This session doesn't run as a saved agent, so it has no memory or "
            "chat of its own"
        )
    return SessionAgent(session, profile, find_chat(db, user_id, profile.id))


def check_may_write(db: Session, agent: SessionAgent, document: AgentDocument) -> None:
    """A team agent's memory and instructions are the whole team's: only its owner
    and admins change the instructions, and what one of the team does in a project
    of their own stays out of both."""
    profile = agent.profile
    if document is INSTRUCTIONS and not can_edit_agent(
        db, agent.session.user_id, profile
    ):
        raise AgentChatRefused(
            f"Only the team's owner and admins can change {profile.name}'s "
            "instructions. Nothing was saved."
        )
    if profile.team_id is None or agent.is_chat:
        return
    team_id = (
        db.scalar(select(Project.team_id).where(Project.id == agent.session.project_id))
        if agent.session.project_id is not None
        else None
    )
    if team_id != profile.team_id:
        raise AgentChatRefused(
            f"{profile.name}'s {document.name} "
            f"{'are' if document is INSTRUCTIONS else 'is'} shared with its team, and "
            "this session isn't in one of the team's projects. Nothing was saved."
        )


def save_document_change(
    db: Session,
    agent: SessionAgent | None,
    document: AgentDocument,
    action: str,
    change: DocumentChange,
) -> None:
    """Commit it, and show it in the session it was made from, if any."""
    if agent is not None and change.changed:
        if agent.chat is not None and agent.is_chat:
            knows_own_change(agent.chat, document, change.revision)
        _show_document_change(db, agent, document, action, change)
    db.commit()


def _show_document_change(
    db: Session,
    agent: SessionAgent,
    document: AgentDocument,
    action: str,
    change: DocumentChange,
) -> None:
    if document is INSTRUCTIONS:
        said = {
            "remember": f"Added to its instructions: {change.line}",
            "forget": f"Removed from its instructions: {change.line}",
        }
    else:
        said = {
            "remember": f"Saved to memory: {change.line}",
            "forget": f"Removed from memory: {change.line}",
        }
    write_line(
        db,
        agent.session,
        said.get(action, f"Rewrote its {document.name}"),
        {
            document.message_key: {
                "action": action,
                "line": change.line,
                "revision": change.revision,
                "agent_profile_id": str(agent.profile.id),
            }
        },
    )


def post_report(
    db: Session, agent: SessionAgent, content: str, message_id: UUID | None = None
) -> tuple[UUID, bool]:
    """Post a run's result into the agent's chat. Returns the chat's session id,
    and False when `message_id` was posted before."""
    if agent.is_chat:
        raise AgentChatRefused("This is the chat already. Just write it here.")
    chat_with = chat_session(db, agent.chat) if agent.chat is not None else None
    if chat_with is None:
        raise AgentChatRefused(
            "The user has no chat with you yet, so the result stays in this session. "
            "Write it here."
        )
    if message_id is not None and db.get(Message, message_id) is not None:
        return chat_with.id, False
    automation = db.execute(
        select(Automation.id, Automation.title)
        .join(AutomationRun, AutomationRun.automation_id == Automation.id)
        .where(
            AutomationRun.agent_instance_id == agent.session.id,
            AutomationRun.user_id == agent.session.user_id,
        )
        .limit(1)
    ).first()
    # Unread, as after a reply. A turn that is running says so itself at its end.
    if chat_with.status not in AT_WORK:
        chat_with.status = AgentStatus.AWAITING_INPUT
        db.flush()
    write_line(
        db,
        chat_with,
        content,
        {
            AGENT_REPORT: {
                "session_id": str(agent.session.id),
                "title": automation.title if automation else agent.session.name,
                "automation_id": str(automation.id) if automation else None,
            }
        },
        message_id=message_id,
    )
    announce_session(db, chat_with)
    chat_id = chat_with.id
    db.commit()
    return chat_id, True
