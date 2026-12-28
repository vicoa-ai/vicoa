"""Hand a session over to another agent (``protocol/agent_switch.py``).

The state of a switch under way is ``instance_metadata.agent_switch``. What each
agent that worked on the session needs to come back to it, its own session id and
until when it knows the chat, is ``instance_metadata.agents_before``.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session, attributes, joinedload

from integrations.headless.control_command import is_control_envelope
from integrations.headless.permission import looks_like_permission_reply
from protocol.agent_catalog import AGENT_CATALOG
from protocol.agent_switch import (
    AGENTS_BEFORE_KEY,
    SWITCH_KEY,
    SWITCH_LIMIT_SECONDS,
    TAKE_OVER_METHOD,
    TAKE_OVER_RPC_TIMEOUT_SECONDS,
    SwitchState,
)
from protocol.run_with import FAILED, RUN_WITH, run_with_of, setting_of, switch_failed
from protocol.session_messages import ANSWERS
from servers.api.recorded_config import effort_key
from servers.chat_history import chat_history
from servers.scheduler.dispatch import to_spawn_metadata
from servers.session_starts import resume_instructions_blocking
from servers.shared.db.queries import create_agent_message, mark_message_consumed
from shared.database.agent_instances import forget_open_prompt, get_or_create_agent_type
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, Message
from shared.database.session import SessionLocal
from shared.session_resume import (
    expand_project_path,
    native_handle_key,
    native_handle_keys,
    resume_agent_slug,
)
from shared.websocket.connection_manager import connection_manager
from shared.websocket.envelope import (
    build_instance_update,
    build_message_update,
    build_new_message_update,
)
from shared.websocket.in_tx import after_commit
from shared.websocket.protocol import watcher_room
from shared.websocket.rpc import RpcError, rpc_router

logger = logging.getLogger(__name__)

_CLOSED = (AgentStatus.COMPLETED, AgentStatus.DELETED)
_START_FAILED = re.compile(
    r"^(?:Couldn't start the session|Failed to launch headless session)[.:]\s*"
)


class SwitchNotFound(Exception):
    """The session or the message is unknown, deleted, or another user's."""


class SwitchOver(Exception):
    """This runner may not take over: the switch failed or was given up."""


@dataclass(frozen=True)
class _Launch:
    token: str
    machine_id: UUID
    params: dict[str, Any]


@dataclass(frozen=True)
class TakenOver:
    history: str | None
    #: ``new-message`` bodies the session's agent has not answered, in order.
    messages: list[dict[str, Any]]


_launching: set[asyncio.Task[None]] = set()


async def switch_agent(
    *, user_id: UUID, session_id: UUID, message_id: UUID
) -> SwitchState:
    """Start the switch ``message_id`` asks for, or say how it is going."""
    state, launch = await asyncio.to_thread(
        _begin_blocking, user_id, session_id, message_id
    )
    if launch is not None:
        task = asyncio.create_task(_launch(user_id, session_id, launch))
        _launching.add(task)
        task.add_done_callback(_launching.discard)
    return state


async def _launch(user_id: UUID, session_id: UUID, launch: _Launch) -> None:
    system_prompt = await asyncio.to_thread(
        resume_instructions_blocking, user_id, session_id
    )
    if system_prompt:
        launch.params["metadata"]["system_prompt"] = system_prompt
    try:
        result = await rpc_router.call(
            str(user_id),
            str(launch.machine_id),
            TAKE_OVER_METHOD,
            launch.params,
            timeout=TAKE_OVER_RPC_TIMEOUT_SECONDS,
        )
    except RpcError as exc:
        reason = (
            "Vicoa on that computer isn't running, or is too old for this."
            if exc.code == "no_handler"
            else "The computer didn't answer in time."
        )
    else:
        error = result.get("error") if isinstance(result, dict) else None
        if not error:
            return
        reason = _START_FAILED.sub("", str(error))
    await asyncio.to_thread(_fail_blocking, user_id, session_id, launch.token, reason)


def _begin_blocking(
    user_id: UUID, session_id: UUID, message_id: UUID
) -> tuple[SwitchState, _Launch | None]:
    with SessionLocal() as db:
        session = _locked_session(db, user_id, session_id)
        message = db.scalar(
            select(Message).where(
                Message.id == message_id,
                Message.agent_instance_id == session_id,
                Message.sender_type == SenderType.USER,
            )
        )
        if message is None:
            raise SwitchNotFound(str(message_id))
        agent = setting_of(message.message_metadata, "agent")
        if switch_failed(message.message_metadata) or _was_cancelled(message):
            return "failed", None
        if agent is None or agent == _agent_of(session):
            return "done", None

        under_way = _switch_of(session)
        if under_way and under_way.get("message_id") == str(message_id):
            if not _is_overdue(under_way):
                return "starting", None
            _fail(db, session, "It didn't start in time.")
            db.commit()
            return "failed", None

        token = uuid4().hex
        _set_metadata(
            session,
            {
                SWITCH_KEY: {
                    "token": token,
                    "message_id": str(message_id),
                    "agent": agent,
                    "started_at": _naive_utc_now().isoformat(),
                }
            },
        )
        # From here on it can't be cancelled or steered.
        consumed = mark_message_consumed(db, message_id)
        if consumed is not None:
            _broadcast(db, session, build_message_update(consumed))
        if session.machine_id is None or not session.project:
            _fail(db, session, "This session has no computer or folder to start it in.")
            db.commit()
            return "failed", None

        resume: dict[str, Any] = {
            "agent_instance_id": str(session_id),
            "take_over": token,
        }
        handle = _before(session).get(agent, {}).get("session_id")
        if handle:
            resume["agent_session_id"] = handle
        launch = _Launch(
            token=token,
            machine_id=session.machine_id,
            params={
                "directory": expand_project_path(session.project, session.home_dir),
                "agent": agent,
                "resume": resume,
                "metadata": to_spawn_metadata(_asked_config(agent, message), None),
            },
        )
        db.commit()
        return "starting", launch


def _asked_config(agent: str, message: Message) -> dict[str, Any]:
    asked = run_with_of(message.message_metadata)
    return {
        "agent": agent,
        "model": asked.get("model"),
        effort_key(agent): asked.get("effort"),
        "opencode_mode" if agent == "opencode" else "permission_mode": asked.get(
            "mode"
        ),
    }


def _fail_blocking(user_id: UUID, session_id: UUID, token: str, reason: str) -> None:
    with SessionLocal() as db:
        session = _locked_session(db, user_id, session_id)
        under_way = _switch_of(session)
        if under_way is None or under_way.get("token") != token:
            return
        _fail(db, session, reason)
        db.commit()


def _fail(db: Session, session: AgentInstance, reason: str) -> None:
    under_way = _switch_of(session) or {}
    _set_metadata(session, {SWITCH_KEY: None})
    message = db.get(Message, UUID(str(under_way["message_id"])))
    if message is not None:
        metadata = dict(message.message_metadata or {})
        metadata[RUN_WITH] = {**run_with_of(metadata), FAILED: True}
        message.message_metadata = metadata
        attributes.flag_modified(message, "message_metadata")
        db.flush()
        _broadcast(db, session, build_message_update(message))

    logger.info("agent switch of session %s failed: %s", session.id, reason)
    notice = create_agent_message(
        db,
        session.id,
        f"Couldn't switch to {agent_label(str(under_way.get('agent')))}. {reason}\n\n"
        f"Send your message again to go on with {agent_label(_agent_of(session))}.",
    )
    if session.status not in _CLOSED:
        session.status = AgentStatus.AWAITING_INPUT
    db.flush()
    db.refresh(notice)
    _broadcast(db, session, build_new_message_update(notice))
    _broadcast(db, session, build_instance_update(session), to_runner=True)


def waiting_switch_blocking(user_id: UUID, session_id: UUID) -> UUID | None:
    """The message a stopped session would start on, if it asks for another agent:
    launching the agent it has would only hand the session over."""
    with SessionLocal() as db:
        session = _locked_session(db, user_id, session_id)
        read_until = db.scalar(
            select(Message.created_at).where(Message.id == session.last_read_message_id)
        )
        unread = select(Message).where(
            Message.agent_instance_id == session_id,
            Message.sender_type == SenderType.USER,
        )
        if read_until is not None:
            unread = unread.where(Message.created_at > read_until)
        waiting = (
            row
            for row in db.scalars(unread.order_by(Message.created_at))
            if _still_waits(row, None)
        )
        first = next(waiting, None)
        agent = setting_of(first.message_metadata, "agent") if first else None
        return first.id if first and agent and agent != _agent_of(session) else None


def take_over_blocking(
    *,
    user_id: UUID,
    session_id: UUID,
    token: str,
    agent_type: str,
    session_config: dict[str, Any],
    remembers: bool,
) -> TakenOver:
    """``remembers``: the agent restored its own conversation, so it is only told
    what was said since."""
    with SessionLocal() as db:
        session = _locked_session(db, user_id, session_id)
        under_way = _switch_of(session)
        if (
            under_way is None
            or under_way.get("token") != token
            or session.status in _CLOSED
        ):
            raise SwitchOver
        message = db.get(Message, UUID(str(under_way["message_id"])))
        if message is None:
            raise SwitchOver

        agent = str(under_way["agent"])
        before = _before(session)
        knows_until = before.get(agent, {}).get("knows_until") if remembers else None
        history = chat_history(
            db,
            session_id,
            before_message=message.id,
            since=_parse_time(knows_until),
            directory=(
                expand_project_path(session.project, session.home_dir)
                if session.project
                else None
            ),
        )
        waiting = [message, *_waiting_after(db, message, under_way)]
        # The new runner's catch-up starts after what it is handed here.
        session.last_read_message_id = db.scalar(
            select(Message.id)
            .where(Message.agent_instance_id == session_id)
            .order_by(Message.created_at.desc())
            .limit(1)
        )

        _swap_agent(session, agent, before)
        session.agent_type_id = get_or_create_agent_type(db, user_id, agent_type).id
        session.session_config = {**session_config, "agent": agent}
        session.rate_limited_until = None
        forget_open_prompt(session)
        session.status = AgentStatus.ACTIVE
        session.last_heartbeat_at = datetime.now(timezone.utc)
        db.flush()
        db.expire(session)
        _broadcast(db, session, build_instance_update(session), to_runner=True)
        taken_over = TakenOver(
            history=history,
            messages=[build_new_message_update(row)["body"] for row in waiting],
        )
        db.commit()
        return taken_over


def _swap_agent(
    session: AgentInstance, agent: str, before: dict[str, dict[str, Any]]
) -> None:
    leaving = _agent_of(session)
    metadata = _metadata_of(session)
    own_id = next(
        (metadata[key] for key in native_handle_keys(leaving) if metadata.get(key)),
        None,
    )
    changes: dict[str, Any] = {
        SWITCH_KEY: None,
        AGENTS_BEFORE_KEY: {
            **{name: known for name, known in before.items() if name != agent},
            leaving: {
                "session_id": own_id,
                "knows_until": _naive_utc_now().isoformat(),
            },
        },
        "usage": None,
        **{key: None for key in native_handle_keys(leaving)},
    }
    key = native_handle_key(agent)
    handle = before.get(agent, {}).get("session_id")
    if key and handle:
        changes[key] = handle
    _set_metadata(session, changes)


def _waiting_after(
    db: Session, message: Message, under_way: Mapping[str, Any]
) -> list[Message]:
    later = db.scalars(
        select(Message)
        .where(
            Message.agent_instance_id == message.agent_instance_id,
            Message.sender_type == SenderType.USER,
            Message.created_at > message.created_at,
        )
        .order_by(Message.created_at)
    )
    started_at = _parse_time(under_way.get("started_at"))
    return [row for row in later if _still_waits(row, started_at)]


def _still_waits(message: Message, switch_started_at: datetime | None) -> bool:
    metadata = message.message_metadata or {}
    queue = metadata.get("queue")
    if isinstance(queue, dict):
        if queue.get("status") not in ("queued", "steer"):
            return False
    elif switch_started_at is not None and message.created_at < switch_started_at:
        # Not queued though the switch was waiting for the turn to end: it
        # answered a prompt of that turn.
        return False
    return not (
        ANSWERS in metadata
        or switch_failed(metadata)
        or is_control_envelope(message.content)
        or looks_like_permission_reply(message.content)
    )


def _locked_session(db: Session, user_id: UUID, session_id: UUID) -> AgentInstance:
    session = db.scalar(
        select(AgentInstance)
        .options(joinedload(AgentInstance.agent_type))
        .where(
            AgentInstance.id == session_id,
            AgentInstance.user_id == user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
        .with_for_update(of=AgentInstance)
    )
    if session is None:
        raise SwitchNotFound(str(session_id))
    return session


def _agent_of(session: AgentInstance) -> str:
    return resume_agent_slug(session.session_config, session.agent_type.name)


def agent_label(agent: str) -> str:
    return next(
        (
            str(entry["label"])
            for entry in AGENT_CATALOG["agents"]
            if entry["id"] == agent
        ),
        agent,
    )


def _was_cancelled(message: Message) -> bool:
    queue = (message.message_metadata or {}).get("queue")
    return isinstance(queue, dict) and queue.get("status") == "cancelled"


def _metadata_of(session: AgentInstance) -> dict[str, Any]:
    metadata = session.instance_metadata
    return metadata if isinstance(metadata, dict) else {}


def _switch_of(session: AgentInstance) -> dict[str, Any] | None:
    under_way = _metadata_of(session).get(SWITCH_KEY)
    return under_way if isinstance(under_way, dict) else None


def _before(session: AgentInstance) -> dict[str, dict[str, Any]]:
    before = _metadata_of(session).get(AGENTS_BEFORE_KEY)
    return (
        {name: known for name, known in before.items() if isinstance(known, dict)}
        if isinstance(before, dict)
        else {}
    )


def _set_metadata(session: AgentInstance, changes: Mapping[str, Any]) -> None:
    """``None`` removes a key. The caller holds the row's lock."""
    merged = {**_metadata_of(session), **changes}
    session.instance_metadata = {
        key: value for key, value in merged.items() if value is not None
    }


def _is_overdue(under_way: Mapping[str, Any]) -> bool:
    started_at = _parse_time(under_way.get("started_at"))
    return started_at is None or _naive_utc_now() - started_at > timedelta(
        seconds=SWITCH_LIMIT_SECONDS
    )


def _naive_utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _parse_time(value: object) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def _broadcast(
    db: Session,
    session: AgentInstance,
    payload: dict[str, Any],
    *,
    to_runner: bool = False,
) -> None:
    user_id = str(session.user_id)
    rooms = [f"user:{user_id}:user-scoped", watcher_room(str(session.id))]
    if to_runner:
        rooms.append(f"user:{user_id}:session:{session.id}")
    after_commit(
        db, lambda: connection_manager.broadcast_update(user_id, payload, rooms)
    )
