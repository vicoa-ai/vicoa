"""Queries over the messages ``protocol/session_messages.py`` describes."""

from sqlalchemy import ColumnElement, false, func

from protocol.prompt_options import prompt_options
from protocol.session_messages import FROM_SESSION_ID

from .models import Message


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
