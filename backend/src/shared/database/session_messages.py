"""Queries over the messages ``protocol/session_messages.py`` describes."""

from sqlalchemy import ColumnElement, false, func

from protocol.prompt_options import prompt_options
from protocol.session_messages import (
    FROM_SESSION_AGENT,
    FROM_SESSION_ID,
    FROM_SESSION_TITLE,
    FROM_STARTER,
    session_header_title,
)

from .models import AgentInstance, Message
from .session_runs import started_by


def sender_metadata(
    sender: AgentInstance, receiver: AgentInstance
) -> dict[str, object]:
    metadata: dict[str, object] = {
        FROM_SESSION_ID: str(sender.id),
        FROM_SESSION_TITLE: session_header_title(sender.name),
        FROM_SESSION_AGENT: sender.agent_type.name,
    }
    if started_by(receiver) == sender.id:
        metadata[FROM_STARTER] = True
    return metadata


def written_by_a_session() -> ColumnElement[bool]:
    """Matches ``ix_messages_from_session_instance_created`` when combined with
    ``sender_type = 'USER'``. NULL for a message without metadata, so use it to
    select these messages and ``not_written_by_a_session`` to leave them out."""
    return Message.message_metadata.has_key(FROM_SESSION_ID)


def not_written_by_a_session() -> ColumnElement[bool]:
    return ~func.coalesce(written_by_a_session(), false())


def asks_the_user(message: Message) -> bool:
    """``requires_user_input`` doesn't tell: it can also mark a turn's last
    message."""
    metadata = message.message_metadata
    return bool(prompt_options(message.content)) or (
        isinstance(metadata, dict) and "ask_user_question" in metadata
    )
