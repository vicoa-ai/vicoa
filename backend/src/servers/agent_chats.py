"""An agent's chat with a person: opening it, putting a new one in its place,
and what the agent's other sessions write into it."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from sqlalchemy import select, update
from sqlalchemy.orm import Session, joinedload

from protocol.agent_chat import AGENT_REPORT
from servers.started_sessions import started_sessions
from shared.access import can_edit_agent
from shared.agent_instructions import agent_instructions, greeting
from shared.agent_profile_resolution import usable_profile_filter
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
from shared.websocket.connection_manager import connection_manager
from shared.websocket.envelope import build_instance_update, build_new_message_update
from shared.websocket.in_tx import after_commit
from shared.websocket.protocol import watcher_room

#: How long a chat that was just opened may take to show up as a session.
_OPENING = timedelta(minutes=2)

_AT_WORK = (AgentStatus.ACTIVE, AgentStatus.STARTING)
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


def _agent(db: Session, user_id: UUID, agent_profile_id: UUID) -> AgentProfile | None:
    return db.scalars(
        select(AgentProfile).where(
            AgentProfile.id == agent_profile_id,
            usable_profile_filter(user_id),
            AgentProfile.is_archived.is_(False),
        )
    ).first()


# ---------------------------------------------------------------------------
# Opening
# ---------------------------------------------------------------------------


def open_chat_blocking(
    user_id: UUID, agent_profile_id: UUID, replaces: UUID | None = None
) -> ChatOpening | None:
    """None when the person can't run this agent. `replaces` is the chat to start
    a new one in place of; if that is no longer the chat, the one there opens."""
    with SessionLocal() as db:
        profile = _agent(db, user_id, agent_profile_id)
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


def link_chat_blocking(user_id: UUID, opening: ChatOpening, session_id: UUID) -> None:
    """Make the session that just started the person's chat with the agent."""
    agent_profile_id = UUID(opening.agent_profile_id)
    with SessionLocal() as db:
        chat = find_chat(db, user_id, agent_profile_id)
        if chat is None:
            return
        replaced = chat_session(db, chat)
        chat.agent_instance_id = session_id
        session = chat_session(db, chat)
        profile = _agent(db, user_id, agent_profile_id)
        if session is not None and profile is not None:
            session.agent_profile_id = profile.id
            session.name = profile.name
            db.flush()
            take_chat_news(db, user_id, session.id)
            # The person's message is there by now, and answers this one.
            _write_line(
                db, session, opening.greeting, None, created_at=opening.opened_at
            )
            _announce_session(db, session)
            if replaced is not None and replaced.id != session.id:
                _put_away(db, replaced, session, profile)
        db.commit()


def _put_away(
    db: Session, old: AgentInstance, new: AgentInstance, profile: AgentProfile
) -> None:
    """`new` takes the place of `old`, which stays in History. One that is still
    at work, or waits for a session it started, stays open to finish."""
    # Imported here to avoid a circular import at module load.
    from backend.db.queries import _notify_terminate

    if old.name == profile.name:
        old.name = _first_words(db, old) or old.name
    db.execute(
        update(Automation)
        .where(
            Automation.user_id == old.user_id,
            Automation.agent_instance_id == old.id,
        )
        .values(agent_instance_id=new.id)
    )
    busy = old.status in _AT_WORK or any(
        started.session.status in _AT_WORK for started in started_sessions(db, old)
    )
    if not busy and old.status != AgentStatus.COMPLETED:
        old.status = AgentStatus.COMPLETED
        old.ended_at = datetime.now(timezone.utc)
        _notify_terminate(db, old.id)
    db.flush()
    _announce_session(db, old)


def _first_words(db: Session, session: AgentInstance) -> str | None:
    """What the person began the chat with, to tell it from the agent's others."""
    first = db.scalar(
        select(Message.content)
        .where(
            Message.agent_instance_id == session.id,
            Message.sender_type == SenderType.USER,
            not_written_by_a_session(),
        )
        .order_by(Message.created_at)
        .limit(1)
    )
    words = " ".join((first or "").split())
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
        _agent(db, user_id, session.agent_profile_id)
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
            "remember": f"Remembered: {change.line}",
            "forget": f"Forgot: {change.line}",
        }
    _write_line(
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
    if chat_with.status not in _AT_WORK:
        chat_with.status = AgentStatus.AWAITING_INPUT
        db.flush()
    _write_line(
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
    _announce_session(db, chat_with)
    chat_id = chat_with.id
    db.commit()
    return chat_id, True


def _write_line(
    db: Session,
    session: AgentInstance,
    content: str,
    metadata: dict | None,
    *,
    message_id: UUID | None = None,
    created_at: datetime | None = None,
) -> None:
    """Add a message the agent's runner didn't write.

    Straight to the table: the usual path also moves the session's read marker
    and status, which belong to the runner.
    """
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


def _announce_session(db: Session, session: AgentInstance) -> None:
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
