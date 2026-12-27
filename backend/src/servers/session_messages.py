"""Deliver a message one agent session sends to another.

The message is always stored first, marked and headed as
``protocol/session_messages.py`` describes, and then something is made sure to
read it:

- the target's agent holds a socket: the broadcast reaches it now, and it waits
  behind a running turn like any user message
- it is stopped: its session is resumed without a prompt. A runner that starts
  catches up on the messages its session has not read, this one included
- its machine can't be reached: the message waits for the agent to come back

An archived session only keeps the message. It is neither reopened nor resumed.
"""

import asyncio
import logging
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session, aliased, joinedload

from integrations.headless.control_command import parse_control_command
from protocol.session_messages import (
    ANSWERS,
    EVENT_DETAIL,
    EVENT_KEY,
    FROM_SESSION_ID,
    SESSION_EVENT,
    format_session_message,
    has_session_header,
)
from servers.scheduler.session_dispatch import resume_session
from servers.session_starts import resume_instructions_blocking
from shared.database.agent_instances import (
    noted_prompt_id,
    withdraw_archive_after_turn,
)
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, Message
from shared.database.session import SessionLocal
from shared.database.session_messages import sender_metadata
from shared.database.session_runs import started_by
from shared.websocket.connection_manager import connection_manager
from shared.websocket.envelope import build_instance_update, build_new_message_update
from shared.websocket.in_tx import after_commit
from shared.websocket.protocol import watcher_room

logger = logging.getLogger(__name__)

#: ``delivered``: the running agent has it, or gets it after its current turn.
#: ``resumed``: the agent was stopped and is starting to read it.
#: ``stored``: nothing will read it for now; ``detail`` says why.
#: ``duplicate``: a message with this event key is already there.
DeliveryStatus = Literal["delivered", "resumed", "stored", "duplicate"]

_PROMPT_ENDING_CONTROLS = frozenset({"interrupt", "ask_user_question"})


class SessionNotFound(Exception):
    """The target or the sender is unknown, deleted, or another user's."""


class PromptClosed(Exception):
    """The prompt has been answered, or nothing is waiting on it any more."""


@dataclass(frozen=True)
class Delivery:
    status: DeliveryStatus
    message_id: str
    detail: str | None = None
    #: The prompt the session waits on, which this message leaves open.
    open_prompt_id: str | None = None


@dataclass(frozen=True)
class _Stored:
    message_id: str
    status: AgentStatus
    duplicate: bool = False
    open_prompt_id: str | None = None


async def send_session_message(
    *,
    user_id: UUID,
    target_id: UUID,
    from_session_id: UUID,
    content: str,
    event_key: str | None = None,
    session_event: str | None = None,
    event_detail: str | None = None,
    answers: UUID | None = None,
) -> Delivery:
    """Store the message in ``target_id``'s session and see that it is read.

    ``answers`` names the open prompt this replies to. It is refused with
    ``PromptClosed`` when that prompt is no longer open, and never resumes a
    session: the prompt went away with the agent's process.
    """
    connected = connection_manager.is_session_connected(str(target_id))
    if answers is not None and not connected:
        raise PromptClosed
    stored = await asyncio.to_thread(
        _store_blocking,
        user_id=user_id,
        target_id=target_id,
        from_session_id=from_session_id,
        content=content,
        event_key=event_key,
        session_event=session_event,
        event_detail=event_detail,
        answers=answers,
        connected=connected,
    )
    if stored.duplicate:
        return Delivery("duplicate", stored.message_id)
    if stored.status == AgentStatus.COMPLETED:
        return Delivery("stored", stored.message_id, "that session is archived")
    # A session still starting reads its messages once it is up.
    if connected or stored.status == AgentStatus.STARTING:
        return Delivery(
            "delivered", stored.message_id, open_prompt_id=stored.open_prompt_id
        )

    resumed = await resume_session(
        user_id=user_id,
        instance_id=target_id,
        system_prompt=await asyncio.to_thread(
            resume_instructions_blocking, user_id, target_id
        ),
    )
    if resumed.status == "fired":
        return Delivery("resumed", stored.message_id)
    if resumed.status == "already_running":
        return Delivery("delivered", stored.message_id)
    return Delivery("stored", stored.message_id, resumed.detail)


def _store_blocking(
    *,
    user_id: UUID,
    target_id: UUID,
    from_session_id: UUID,
    content: str,
    event_key: str | None,
    session_event: str | None,
    event_detail: str | None,
    answers: UUID | None,
    connected: bool,
) -> _Stored:
    with SessionLocal() as db:
        sender = _owned_session(db, user_id, from_session_id)
        # Locked: of two requests with one event key, the second must see the
        # first one's message.
        target = _owned_session(db, user_id, target_id, lock=True)

        if event_key is not None:
            sent = db.scalar(
                select(Message.id).where(
                    Message.agent_instance_id == target_id,
                    Message.sender_type == SenderType.USER,
                    Message.message_metadata.has_key(FROM_SESSION_ID),
                    Message.message_metadata[EVENT_KEY].astext == event_key,
                )
            )
            if sent is not None:
                return _Stored(str(sent), target.status, duplicate=True)

        archived = target.status == AgentStatus.COMPLETED
        prompt_id = None if archived else open_prompt_id(db, target)
        if answers is not None and answers != prompt_id:
            raise PromptClosed

        metadata = sender_metadata(sender.id, sender.name, target)
        if session_event is not None:
            metadata[SESSION_EVENT] = session_event
        if event_detail:
            metadata[EVENT_DETAIL] = event_detail
        if event_key is not None:
            metadata[EVENT_KEY] = event_key
        if answers is not None:
            # As given: runners compare it with the prompt's option labels.
            metadata[ANSWERS] = str(answers)
            text = content
        else:
            text = format_session_message(str(sender.id), sender.name, content)

        starts_a_turn = (
            connected
            and not archived
            and target.status != AgentStatus.ACTIVE
            and (prompt_id is None or answers is not None)
        )
        if not archived and not starts_a_turn:
            metadata["queue"] = {"status": "queued"}

        message = Message(
            agent_instance_id=target_id,
            sender_type=SenderType.USER,
            content=text,
            requires_user_input=False,
            message_metadata=metadata,
        )
        db.add(message)
        db.flush()
        db.refresh(message)

        rooms = [f"user:{user_id}:user-scoped", watcher_room(str(target_id))]
        if not archived:
            withdraw_archive_after_turn(target)
            rooms.append(f"user:{user_id}:session:{target_id}")
        payloads = [build_new_message_update(message)]
        if starts_a_turn:
            target.status = AgentStatus.ACTIVE
            db.flush()
            payloads.append(build_instance_update(target))

        # It may have been archived or stopped when the starter's runner connected.
        written_by_starter = started_by(target) == from_session_id

        def broadcast() -> None:
            if written_by_starter:
                connection_manager.watch_for_starter(
                    str(from_session_id), str(target_id)
                )
            for payload in payloads:
                connection_manager.broadcast_update(str(user_id), payload, rooms)

        after_commit(db, broadcast)
        still_open = connected and prompt_id is not None and answers is None
        stored = _Stored(
            str(message.id),
            target.status,
            open_prompt_id=str(prompt_id) if still_open else None,
        )
        db.commit()
        return stored


def _owned_session(
    db: Session, user_id: UUID, session_id: UUID, *, lock: bool = False
) -> AgentInstance:
    query = (
        db.query(AgentInstance)
        .options(joinedload(AgentInstance.agent_type))
        .filter(
            AgentInstance.id == session_id,
            AgentInstance.user_id == user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
    )
    if lock:
        query = query.with_for_update(of=AgentInstance)
    session = query.first()
    if session is None:
        raise SessionNotFound(str(session_id))
    return session


def open_prompt_id(db: Session, session: AgentInstance) -> UUID | None:
    prompt_id = noted_prompt_id(session)
    if prompt_id is None:
        return None
    prompt = aliased(Message)
    replies = db.scalars(
        select(Message)
        .join(prompt, prompt.id == prompt_id)
        .where(
            Message.agent_instance_id == session.id,
            Message.sender_type == SenderType.USER,
            Message.created_at > prompt.created_at,
        )
    )
    return None if any(_ends_a_prompt(reply) for reply in replies) else prompt_id


def _ends_a_prompt(message: Message) -> bool:
    metadata = message.message_metadata
    if isinstance(metadata, dict) and FROM_SESSION_ID in metadata:
        return ANSWERS in metadata
    if has_session_header(message.content):
        return False
    control = parse_control_command(message.content)
    return control is None or control["setting"] in _PROMPT_ENDING_CONTROLS
