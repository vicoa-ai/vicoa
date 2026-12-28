"""A session's chat as text, for an agent that wasn't there when it was said.

It carries what the user and the agent said and, per turn, one line naming the
files the agent edited. Other tool rows are left out: they are nearly all of a
transcript by volume and say little the agent's prose doesn't. The web's
``apps/web/lib/fork-session.ts`` writes the same block when a chat is forked.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from integrations.headless.auq import is_persist_only_message
from integrations.headless.control_command import (
    CONTROL_JSON_PATTERN,
    is_control_envelope,
)
from protocol.agent_chat import STARTED_FRESH
from protocol.run_with import switch_failed
from shared.database.enums import SenderType
from shared.database.models import Message

MAX_ENTRY_CHARS = 8000
MAX_TOTAL_CHARS = 120_000
MAX_EDITED_PATHS = 20

_WAITING_LINE = "Waiting for your input..."
_UNSAID_QUEUE_STATES = frozenset({"queued", "steer", "cancelled"})

_TOOL_ROW = re.compile(
    r"^\s*(?:🔧|Using tool:|\*\*Exec:\*\*|✏️ Applying patch to)", re.IGNORECASE
)
_EDIT_ROW = re.compile(
    r"^\s*(?:🔧\s*)?Using tool:\s*\**(?P<tool>[A-Za-z_]+)\**\s+-\s*(?P<detail>.+)$"
)
_EDIT_TOOLS = frozenset(
    {
        "edit",
        "multiedit",
        "write",
        "notebookedit",
        "applypatch",
        "edited",
        "edit_file",
        "write_file",
        "create_file",
        "apply_patch",
    }
)


@dataclass(frozen=True)
class ChatRow:
    from_user: bool
    content: str
    metadata: dict[str, Any]
    created_at: datetime

    @property
    def said_at(self) -> datetime:
        """When the agent got it: a message can wait in the queue for a while."""
        queue = self.metadata.get("queue")
        consumed_at = queue.get("consumed_at") if isinstance(queue, dict) else None
        if isinstance(consumed_at, str):
            try:
                return _naive_utc(datetime.fromisoformat(consumed_at))
            except ValueError:
                pass
        return _naive_utc(self.created_at)


def chat_history(
    db: Session,
    session_id: UUID,
    *,
    before_message: UUID,
    since: datetime | None = None,
    directory: str | None = None,
) -> str | None:
    """What was said, as one block to put before the agent's next prompt.

    ``before_message`` is the message that prompt is about. With ``since``, only
    what was said after it. Nothing from before the chat was last started afresh.
    ``None`` when there is nothing to tell.
    """
    return render_history(
        _said(_newest_first(db, session_id, before_message, since), since),
        directory=directory,
        is_update=since is not None,
    )


def _newest_first(
    db: Session, session_id: UUID, before_message: UUID, since: datetime | None
) -> Iterator[ChatRow]:
    query = (
        select(
            Message.sender_type,
            func.left(Message.content, MAX_ENTRY_CHARS + 1),
            Message.message_metadata,
            Message.created_at,
        )
        .where(
            Message.agent_instance_id == session_id,
            Message.id != before_message,
            func.coalesce(Message.message_metadata.has_key("thinking"), False).is_(
                False
            ),
        )
        .order_by(Message.created_at.desc())
        .execution_options(yield_per=500)
    )
    if since is not None:
        consumed_at = Message.message_metadata[("queue", "consumed_at")].astext
        query = query.where(
            or_(
                Message.created_at > since,
                and_(
                    Message.sender_type == SenderType.USER,
                    consumed_at > since.replace(tzinfo=timezone.utc).isoformat(),
                ),
            )
        )
    for sender_type, content, metadata, created_at in db.execute(query):
        yield ChatRow(
            from_user=sender_type == SenderType.USER,
            content=content or "",
            metadata=metadata if isinstance(metadata, dict) else {},
            created_at=created_at,
        )


def _said(rows: Iterable[ChatRow], since: datetime | None) -> list[ChatRow]:
    """The rows worth telling, oldest first, as many as the budget takes."""
    said: list[ChatRow] = []
    total = 0
    for row in rows:
        if STARTED_FRESH in row.metadata:
            break
        if since is not None and row.said_at <= since:
            continue
        text = _prose(row)
        if text is None and not _edited_paths(row):
            continue
        said.append(row)
        total += min(len(text or ""), MAX_ENTRY_CHARS)
        if total > MAX_TOTAL_CHARS:
            break
    return sorted(reversed(said), key=lambda row: row.said_at)


def render_history(
    rows: Iterable[ChatRow], *, directory: str | None = None, is_update: bool = False
) -> str | None:
    entries: list[str] = []
    edited: list[str] = []

    def close_turn() -> None:
        if not edited:
            return
        more = len(edited) - MAX_EDITED_PATHS
        shown = ", ".join(edited[:MAX_EDITED_PATHS])
        line = f"  [edited: {shown}{f', … +{more} more' if more > 0 else ''}]"
        if entries and not entries[-1].startswith("User: "):
            entries[-1] += f"\n{line}"
        else:
            entries.append(line)
        edited.clear()

    for row in rows:
        text = _prose(row)
        if row.from_user:
            close_turn()
            if text:
                entries.append(f"User: {text}")
        elif text:
            entries.append(f"Agent: {text}")
        else:
            for path in _edited_paths(row):
                shown = _relative(path, directory)
                if shown not in edited:
                    edited.append(shown)
    close_turn()
    if not entries:
        return None

    omitted = 0
    total = sum(len(entry) + 1 for entry in entries)
    while len(entries) > 1 and total > MAX_TOTAL_CHARS:
        total -= len(entries.pop(0)) + 1
        omitted += 1
    if omitted:
        entries.insert(0, "… earlier messages omitted …")

    header = (
        "Said in this chat while another coding agent answered, for context."
        if is_update
        else "This chat was with another coding agent until now. "
        "What was said so far, for context."
    )
    return "\n".join(
        [
            "<chat-history>",
            header,
            "Tool outputs are not included; re-read any file you need.",
            "",
            *entries,
            "</chat-history>",
        ]
    )


def _prose(row: ChatRow) -> str | None:
    content = row.content
    if row.from_user:
        queue = row.metadata.get("queue")
        state = queue.get("status") if isinstance(queue, dict) else None
        if state in _UNSAID_QUEUE_STATES or switch_failed(row.metadata):
            return None
        if is_control_envelope(content):
            if not is_persist_only_message(content):
                return None
            # What the user answered to a question.
            content = CONTROL_JSON_PATTERN.sub("", content)
    else:
        asked = _asked(row.metadata)
        if asked:
            return asked
        if _TOOL_ROW.match(content):
            return None
    text = content.strip()
    if not text or text == _WAITING_LINE:
        return None
    if len(text) > MAX_ENTRY_CHARS:
        return f"{text[:MAX_ENTRY_CHARS]}\n… (truncated)"
    return text


def _asked(metadata: dict[str, Any]) -> str | None:
    """The message itself only holds the tool's name."""
    prompt = metadata.get("ask_user_question")
    questions = prompt.get("questions") if isinstance(prompt, dict) else None
    if not isinstance(questions, list):
        return None
    asked: list[str] = []
    for question in questions:
        text = question.get("question") if isinstance(question, dict) else None
        if not isinstance(text, str) or not text.strip():
            continue
        options = question.get("options")
        labels = [
            str(option["label"])
            for option in (options if isinstance(options, list) else [])
            if isinstance(option, dict) and option.get("label")
        ]
        asked.append(
            f"{text.strip()} ({' / '.join(labels)})" if labels else text.strip()
        )
    return "\n".join(asked)[:MAX_ENTRY_CHARS] or None


def _edited_paths(row: ChatRow) -> list[str]:
    if row.from_user:
        return []
    match = _EDIT_ROW.match(row.content.split("\n", 1)[0])
    if match is None or match["tool"].lower() not in _EDIT_TOOLS:
        return []
    spans = re.findall(r"`([^`]+)`", match["detail"]) or [match["detail"].strip()]
    paths: list[str] = []
    for span in spans:
        if span.startswith(("{", "[")):
            continue
        path = span if not re.search(r"\s", span) else _path_in(span)
        if path:
            paths.append(path)
    return paths


def _path_in(title: str) -> str | None:
    """``Writing to src/a.ts``: the first word that looks like a path."""
    for word in title.split():
        cleaned = word.lstrip("('\"[").rstrip(")'\",;:.]")
        if re.search(r"[/\\]|\.[A-Za-z0-9]{1,8}$", cleaned):
            return cleaned
    return None


def _relative(path: str, directory: str | None) -> str:
    base = (directory or "").rstrip("/")
    return path[len(base) + 1 :] if base and path.startswith(f"{base}/") else path


def _naive_utc(value: datetime) -> datetime:
    """Like ``messages.created_at``, which has no time zone."""
    if value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)
