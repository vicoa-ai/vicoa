"""An agent's standing chat with a person: opening it, starting afresh in it,
and what the agent's other sessions write into it."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from protocol.agent_chat import (
    AGENT_INSTRUCTIONS,
    AGENT_MEMORY,
    AGENT_REPORT,
    FRESH_PARAM,
    START_FRESH_CAPABILITY,
    STARTED_FRESH,
)
from protocol.agent_switch import AGENTS_BEFORE_KEY, SWITCH_KEY
from protocol.session_messages import FROM_SESSION_ID
from servers.session_messages import open_prompt_id
from servers.started_sessions import started_sessions
from shared.access import can_edit_agent
from shared.agent_document import note_count
from shared.agent_instructions import agent_instructions, greeting
from shared.agent_profile_resolution import usable_profile_filter
from shared.database.agent_chat_models import AgentChat
from shared.database.agent_chats import (
    agent_home,
    chat_of_session,
    chat_session,
    ensure_chat,
    find_chat,
    knows_own_change,
    take_chat_news,
)
from shared.database.agent_documents import (
    INSTRUCTIONS,
    MEMORY,
    AgentDocument,
    DocumentChange,
)
from shared.database.agent_profile_models import AgentProfile
from shared.database.automation_models import Automation, AutomationRun
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, Message
from shared.database.session import SessionLocal
from shared.database.task_models import Project
from shared.session_resume import (
    AGENT_SESSION_HANDLE_KEYS,
    CLAUDE_SESSION_KEY,
    resume_agent_slug,
)
from shared.websocket.connection_manager import connection_manager
from shared.websocket.envelope import build_instance_update, build_new_message_update
from shared.websocket.in_tx import after_commit
from shared.websocket.protocol import watcher_room

#: How long a chat that was just opened may take to show up as a session.
_OPENING = timedelta(minutes=2)

_CARRIED_MESSAGES = 3
_CARRIED_MESSAGE_CHARS = 1_500
#: How far back to look for them, past tool calls.
_RECENT_MESSAGES = 60
_TOOL_MESSAGE = re.compile(r"^\s*(?:🔧\s*)?Using tool:", re.IGNORECASE)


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


@dataclass(frozen=True)
class FreshStart:
    """Everything a relaunch without the old conversation needs, worked out
    before the agent is touched."""

    session_id: UUID
    chat_owner_id: UUID
    agent_profile_id: UUID
    system_prompt: str
    #: The id the agent's new conversation gets, for an agent whose
    #: conversation ids Vicoa chooses.
    conversation_id: str | None
    carried: str
    summary: dict
    old_handles: dict[str, str] = field(default_factory=dict)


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


def open_chat_blocking(user_id: UUID, agent_profile_id: UUID) -> ChatOpening | None:
    """None when the person can't run this agent."""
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
                str(chat.agent_instance_id) if session is not None or opening else None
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
        chat.agent_instance_id = session_id
        # A new session knows nothing of the one it replaces.
        chat.fresh_context = None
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
        db.commit()


# ---------------------------------------------------------------------------
# Starting afresh
# ---------------------------------------------------------------------------


def prepare_fresh_blocking(user_id: UUID, session_id: UUID) -> FreshStart:
    with SessionLocal() as db:
        chat = chat_of_session(db, user_id, session_id)
        session = chat_session(db, chat) if chat is not None else None
        profile = _agent(db, user_id, chat.agent_profile_id) if chat else None
        if chat is None or session is None or profile is None:
            raise AgentChatRefused("Only an agent's chat can be started afresh")
        machine = session.machine
        metadata = machine.machine_metadata if machine is not None else None
        capabilities = (metadata or {}).get("capabilities")
        if START_FRESH_CAPABILITY not in (capabilities or ()):
            raise AgentChatRefused(
                "The Vicoa CLI on that computer is too old to start fresh. Update it "
                "there."
            )
        carried, summary = _carry_over(db, session, profile)
        meta = session.instance_metadata or {}
        agent = resume_agent_slug(session.session_config, session.agent_type.name)
        return FreshStart(
            session_id=session.id,
            chat_owner_id=user_id,
            agent_profile_id=profile.id,
            system_prompt=agent_instructions(
                db, user_id, profile, session_id=session.id, carried=carried
            ),
            conversation_id=str(uuid4()) if agent == "claude" else None,
            carried=carried,
            summary=summary,
            old_handles={
                key: meta[key] for key in AGENT_SESSION_HANDLE_KEYS if meta.get(key)
            },
        )


def record_fresh_blocking(fresh: FreshStart) -> None:
    """After the agent is up again: forget the old conversation, and mark the
    place in the chat."""
    with SessionLocal() as db:
        chat = find_chat(db, fresh.chat_owner_id, fresh.agent_profile_id)
        session = chat_session(db, chat) if chat is not None else None
        if chat is None or session is None or session.id != fresh.session_id:
            return
        chat.fresh_context = fresh.carried
        take_chat_news(db, fresh.chat_owner_id, session.id)
        db.refresh(session, with_for_update=True)
        metadata = dict(session.instance_metadata or {})
        for key, handle in fresh.old_handles.items():
            # The relaunched agent may have written its new one by now.
            if metadata.get(key) == handle:
                metadata.pop(key)
        if fresh.conversation_id is not None:
            metadata[CLAUDE_SESSION_KEY] = fresh.conversation_id
        metadata.pop(SWITCH_KEY, None)
        before = metadata.pop(AGENTS_BEFORE_KEY, None) or {}
        if "claude" in before:
            # Without an id of its own it would find its first conversation
            # again, which is filed under the session's.
            metadata[AGENTS_BEFORE_KEY] = {"claude": {"session_id": str(uuid4())}}
        usage = metadata.get("usage")
        if isinstance(usage, dict):
            metadata["usage"] = {
                key: value for key, value in usage.items() if key != "context"
            }
        session.instance_metadata = metadata or None
        db.flush()
        _write_line(
            db,
            session,
            "Started fresh",
            {STARTED_FRESH: fresh.summary},
        )
        _announce_session(db, session)
        db.commit()


def apply_fresh_to_spawn(params: dict, fresh: FreshStart) -> None:
    """Turn a resume into a launch without the earlier conversation."""
    resume = params["resume"]
    resume[FRESH_PARAM] = True
    resume.pop("agent_session_id", None)
    if fresh.conversation_id is not None:
        resume["agent_session_id"] = fresh.conversation_id


def _carry_over(
    db: Session, session: AgentInstance, profile: AgentProfile
) -> tuple[str, dict]:
    """What the agent is given of the old conversation, as text for it and as
    the list the chat shows."""
    lines: list[str] = []
    said = _last_messages(db, session)
    if said:
        lines.append("The last things said:")
        for message in said:
            who = "The user" if message.sender_type == SenderType.USER else "You"
            text = message.content.strip()
            if len(text) > _CARRIED_MESSAGE_CHARS:
                text = f"{text[:_CARRIED_MESSAGE_CHARS].rstrip()}…"
            quoted = text.replace("\n", "\n> ")
            lines.append(f"\n{who}:\n> {quoted}")
    still_open = [
        started
        for started in started_sessions(db, session)
        if started.session.status
        not in (AgentStatus.COMPLETED, AgentStatus.FAILED, AgentStatus.KILLED)
    ]
    sessions = []
    if still_open:
        lines.append("\nSessions you started that are still open:")
    for started in still_open:
        waiting = open_prompt_id(db, started.session) is not None
        state = (
            "waiting for an answer"
            if waiting
            else "working"
            if started.session.status in (AgentStatus.ACTIVE, AgentStatus.STARTING)
            else "idle"
        )
        title = started.session.name or "Untitled"
        lines.append(f"- {title} ({started.session.id}): {state}")
        sessions.append(
            {"id": str(started.session.id), "title": title, "waiting": waiting}
        )
    summary = {
        "memory_lines": note_count(MEMORY.read(db, profile.id).content),
        "messages": len(said),
        "sessions": sessions,
    }
    return "\n".join(lines).strip() or "Nothing was going on.", summary


def _last_messages(db: Session, session: AgentInstance) -> list[Message]:
    """The last few things the two of them said, oldest first."""
    recent = db.scalars(
        select(Message)
        .where(Message.agent_instance_id == session.id)
        .order_by(Message.created_at.desc())
        .limit(_RECENT_MESSAGES)
    )
    kept: list[Message] = []
    for message in recent:
        metadata = message.message_metadata or {}
        if STARTED_FRESH in metadata:
            break
        if (
            not message.content.strip()
            or _TOOL_MESSAGE.match(message.content)
            or '"type":"control"' in message.content.replace(" ", "")
            or any(
                key in metadata
                for key in (
                    AGENT_MEMORY,
                    AGENT_INSTRUCTIONS,
                    FROM_SESSION_ID,
                    "subagent",
                )
            )
        ):
            continue
        kept.append(message)
        if len(kept) == _CARRIED_MESSAGES:
            break
    return kept[::-1]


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
    if chat_with.status not in (AgentStatus.ACTIVE, AgentStatus.STARTING):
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
