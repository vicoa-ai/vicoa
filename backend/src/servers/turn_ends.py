"""Whether anyone but the user hears that a session's turn ended.

A turn another session began is quiet when that session's side will pick it up:
its starter's runner is following it, or the session itself still expects to
hear from one it started. A turn the user began never is, and neither is a
prompt, which doesn't come through here.
"""

from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from integrations.headless.control_command import parse_control_command
from protocol.session_messages import ANSWERS, FROM_SESSION_ID, has_session_header
from servers.started_sessions import StartedSession, started_sessions
from shared.database.agent_instances import note_turn_end
from shared.database.enums import AgentStatus, SenderType
from shared.database.liveness import LiveState
from shared.database.models import AgentInstance, Message
from shared.database.session_runs import started_by
from shared.websocket.connection_manager import connection_manager

#: How far back to look past messages that begin no turn: controls, answers to
#: a prompt, and queued ones.
_RECENT_USER_MESSAGES = 50


def settle_turn_end(db: Session, session: AgentInstance) -> bool:
    """Record on the session how its turn ended; return whether it is quiet.

    Writes ``instance_metadata``, so the caller holds the row's lock.
    """
    waiting = any(_is_expected(started) for started in started_sessions(db, session))
    quiet = _begun_by_a_session(db, session) and (
        waiting or _starter_is_following(session)
    )
    note_turn_end(session, quiet=quiet, waiting=waiting)
    return quiet


def _is_expected(started: StartedSession) -> bool:
    """The session's own runner will hear from this one without anyone's help."""
    session = started.session
    if not started.is_awaited or started.live_state in (
        LiveState.MACHINE_OFFLINE,
        LiveState.AGENT_STOPPED,
    ):
        return False
    if session.status in (AgentStatus.STARTING, AgentStatus.ACTIVE):
        return True
    # Idle and not reported yet: the runner following it is about to say so,
    # unless a usage limit ended its turn.
    limited_until = session.rate_limited_until
    return (
        session.status in (AgentStatus.AWAITING_INPUT, AgentStatus.REVIEWED)
        and _starter_is_following(session)
        and (limited_until is None or limited_until <= datetime.now(timezone.utc))
    )


def _starter_is_following(session: AgentInstance) -> bool:
    starter_id = started_by(session)
    return starter_id is not None and connection_manager.is_followed_by_starter(
        str(starter_id), str(session.id)
    )


def _begun_by_a_session(db: Session, session: AgentInstance) -> bool:
    messages = db.scalars(
        select(Message)
        .where(
            Message.agent_instance_id == session.id,
            Message.sender_type == SenderType.USER,
        )
        .order_by(Message.created_at.desc())
        .limit(_RECENT_USER_MESSAGES)
    )
    for message in messages:
        metadata = message.message_metadata or {}
        queue = metadata.get("queue")
        if isinstance(queue, dict) and queue.get("status") == "queued":
            continue
        if ANSWERS in metadata:
            continue
        if parse_control_command(message.content) is not None:
            continue
        return FROM_SESSION_ID in metadata or has_session_header(message.content)
    return False
