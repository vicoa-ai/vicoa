"""OpenCode sessions on this machine, read from its SQLite database.

OpenCode keeps every session, whichever client started it (the terminal, its
desktop app, an editor over ACP), in ``opencode.db``: a ``session`` row, a
``message`` row per message and a ``part`` row per piece of one (text,
reasoning, a tool call with its result). It doesn't record which client that
was, so these sessions carry no source.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
from contextlib import closing
from itertools import takewhile
from pathlib import Path
from typing import Any, Iterable

from integrations.headless.format_tools import format_tool_use
from integrations.headless.thinking import build_thinking_metadata

from .common import image_note, one_line, open_read_only, within
from .types import (
    HistoryMessage,
    LocalSession,
    LocalSessionError,
    LocalSessionNotFound,
    Transcript,
)

AGENT = "opencode"
LABEL = "OpenCode"

#: OpenCode's own title until it has written a better one.
_PLACEHOLDER_TITLE_RE = re.compile(r"^New session - \d{4}-\d{2}-\d{2}T")

#: A sub-agent's session has a parent; a session nobody wrote in has no message.
_LISTED = """
    parent_id IS NULL AND time_archived IS NULL
    AND EXISTS (SELECT 1 FROM message WHERE message.session_id = session.id)
"""

#: OpenCode tool -> (Vicoa tool card, {OpenCode argument: card argument}).
_TOOL_CARDS: dict[str, tuple[str, dict[str, str]]] = {
    "read": ("Read", {"filePath": "file_path", "offset": "offset", "limit": "limit"}),
    "write": ("Write", {"filePath": "file_path", "content": "content"}),
    "edit": (
        "Edit",
        {
            "filePath": "file_path",
            "oldString": "old_string",
            "newString": "new_string",
            "replaceAll": "replace_all",
        },
    ),
    "bash": ("Bash", {"command": "command"}),
    "grep": ("Grep", {"pattern": "pattern", "path": "path"}),
    "glob": ("Glob", {"pattern": "pattern", "path": "path"}),
    "task": (
        "Agent",
        {
            "description": "description",
            "prompt": "prompt",
            "subagent_type": "subagent_type",
        },
    ),
    "todowrite": ("TodoWrite", {"todos": "todos"}),
    "skill": ("Skill", {"name": "skill"}),
    "webfetch": ("WebFetch", {"url": "url"}),
    "websearch": ("WebSearch", {"query": "query"}),
}


def database_path() -> Path:
    """Where OpenCode keeps its sessions (honours ``XDG_DATA_HOME``, as it does)."""
    data = os.environ.get("XDG_DATA_HOME")
    base = Path(data) if data else Path.home() / ".local" / "share"
    return base / "opencode" / "opencode.db"


def _query(sql: str, args: Iterable[object] = ()) -> list[sqlite3.Row]:
    path = database_path()
    if not path.is_file():
        return []
    try:
        with closing(open_read_only(path, LABEL)) as db:
            return db.execute(sql, tuple(args)).fetchall()
    except sqlite3.OperationalError as exc:
        if "no such" in str(exc):
            raise LocalSessionError(
                "This version of OpenCode keeps its sessions differently; "
                "update OpenCode and try again"
            ) from exc
        raise LocalSessionError(f"Couldn't read OpenCode sessions: {exc}") from exc


def _json(raw: object) -> dict[str, Any]:
    if not isinstance(raw, str):
        return {}
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return value if isinstance(value, dict) else {}


def _dict(value: object) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _seconds(milliseconds: object) -> float | None:
    if not isinstance(milliseconds, (int, float)) or milliseconds <= 0:
        return None
    return milliseconds / 1000


def _first_prompt(session_id: str) -> str:
    rows = _query(
        """
        SELECT part.data FROM part JOIN message ON message.id = part.message_id
        WHERE part.session_id = ? AND json_extract(message.data, '$.role') = 'user'
        ORDER BY message.time_created, message.id, part.id LIMIT 20
        """,
        [session_id],
    )
    texts = (_prompt_text([_json(row["data"])]) for row in rows)
    return next((text for text in texts if text), "")


def _session_from(row: sqlite3.Row) -> LocalSession:
    title = str(row["title"] or "").strip()
    if not title or _PLACEHOLDER_TITLE_RE.match(title):
        title = _first_prompt(row["id"])
    return LocalSession(
        agent=AGENT,
        native_id=row["id"],
        title=one_line(title) or "Untitled session",
        cwd=row["directory"] or None,
        updated_at=_seconds(row["time_updated"]) or _seconds(row["time_created"]),
        created_at=_seconds(row["time_created"]),
    )


def list_sessions(
    *, directory: str | None = None, limit: int = 50, include_scripted: bool = False
) -> list[LocalSession]:
    """``include_scripted`` changes nothing: OpenCode doesn't record that a script ran a
    session."""
    rows = _query(
        f"""
        SELECT id, title, directory, time_created, time_updated FROM session
        WHERE {_LISTED} ORDER BY time_updated DESC
        """
    )
    listed = [
        row
        for row in rows
        if row["directory"]
        and (directory is None or within(row["directory"], directory))
    ]
    return [_session_from(row) for row in listed[:limit]]


def has_session(native_id: str) -> bool:
    try:
        return bool(_query("SELECT 1 FROM session WHERE id = ?", [native_id]))
    except LocalSessionError:
        return False


def _prompt_text(parts: Iterable[dict[str, Any]]) -> str:
    """``synthetic`` text is OpenCode's own (an attached file's contents, "continue"
    after a compaction)."""
    texts: list[str] = []
    images = 0
    for part in parts:
        if part.get("type") == "text":
            if part.get("text") and not (part.get("synthetic") or part.get("ignored")):
                texts.append(str(part["text"]))
        elif part.get("type") == "file":
            images += str(part.get("mime") or "").startswith("image/")
    if images and not texts:
        return image_note(images)
    return "\n".join(texts).strip()


def _tool_header(tool: str, arguments: dict[str, Any]) -> str:
    card = _TOOL_CARDS.get(tool)
    if card is None:
        return format_tool_use(tool, arguments)
    name, renamed = card
    return format_tool_use(
        name, {to: arguments[key] for key, to in renamed.items() if key in arguments}
    )


def _tool_rows(part: dict[str, Any], at: float) -> list[HistoryMessage]:
    """The output is left out, as for Claude; only a failure is shown."""
    state = _dict(part.get("state"))
    header = _tool_header(str(part.get("tool") or "tool"), _dict(state.get("input")))
    rows = [HistoryMessage("agent", header, at)]
    if state.get("status") == "error":
        failure = f"⚠️ Tool failed: {one_line(str(state.get('error')), 400)}"
        rows.append(HistoryMessage("agent", failure, at))
    return rows


def _turn_error(message: dict[str, Any]) -> str | None:
    error = _dict(message.get("error"))
    if not error or error.get("name") == "MessageAbortedError":
        return None
    reason = _dict(error.get("data")).get("message") or error.get("name")
    return f"This turn failed: {reason}" if reason else "This turn failed."


def convert_message(
    message: dict[str, Any], parts: list[dict[str, Any]]
) -> list[HistoryMessage]:
    times = _dict(message.get("time"))
    at = _seconds(times.get("created"))
    if at is None:
        return []
    if message.get("role") == "user":
        text = _prompt_text(parts)
        return [HistoryMessage("user", text, at)] if text else []
    if message.get("summary"):
        # What a compaction wrote; the turns it sums up are still here.
        return []
    rows: list[HistoryMessage] = []
    for part in parts:
        kind = part.get("type")
        started = _dict(part.get("time")) or _dict(_dict(part.get("state")).get("time"))
        # Rows are shown by time, and not every part has one.
        earliest = rows[-1].created_at if rows else at
        part_at = max(_seconds(started.get("start")) or earliest, earliest)
        text = str(part.get("text") or "").strip()
        if kind == "tool":
            rows.extend(_tool_rows(part, part_at))
        elif kind == "reasoning" and text:
            rows.append(
                HistoryMessage("agent", text, part_at, build_thinking_metadata(AGENT))
            )
        elif kind == "text" and text:
            rows.append(HistoryMessage("agent", text, part_at))
    failure = _turn_error(message)
    if failure:
        rows.append(
            HistoryMessage("agent", failure, rows[-1].created_at if rows else at)
        )
    return rows


def recorded_config(messages: Iterable[dict[str, Any]]) -> dict[str, str]:
    """The model, variant and agent (Build, Plan) of the last prompt."""
    config: dict[str, str] = {}
    for message in messages:
        if message.get("role") != "user":
            continue
        model = _dict(message.get("model"))
        provider, model_id = model.get("providerID"), model.get("modelID")
        # Older versions keep the variant beside the model, not in it.
        variant = model.get("variant") or message.get("variant")
        recorded = {
            "model": f"{provider}/{model_id}" if provider and model_id else None,
            "thinking_effort": variant if variant != "default" else None,
            "opencode_mode": message.get("agent"),
        }
        config = {key: str(value) for key, value in recorded.items() if value}
    return config


def _kept(
    messages: list[tuple[str, dict[str, Any]]], reverted_from: object
) -> list[tuple[str, dict[str, Any]]]:
    """OpenCode drops undone turns for good on the next prompt, so the agent won't have
    them either."""
    return list(takewhile(lambda message: message[0] != reverted_from, messages))


def read_transcript(native_id: str) -> Transcript:
    found = _query("SELECT * FROM session WHERE id = ?", [native_id])
    if not found:
        raise LocalSessionNotFound(f"No OpenCode session {native_id} on this machine")
    row = found[0]
    messages = _kept(
        [
            (message["id"], _json(message["data"]))
            for message in _query(
                "SELECT id, data FROM message WHERE session_id = ? "
                "ORDER BY time_created, id",
                [native_id],
            )
        ],
        _json(row["revert"]).get("messageID"),
    )
    parts: dict[str, list[dict[str, Any]]] = {}
    for part in _query(
        "SELECT message_id, data FROM part WHERE session_id = ? ORDER BY id",
        [native_id],
    ):
        parts.setdefault(part["message_id"], []).append(_json(part["data"]))
    return Transcript(
        session=_session_from(row),
        messages=[
            converted
            for message_id, message in messages
            for converted in convert_message(message, parts.get(message_id, []))
        ],
        config=recorded_config(message for _, message in messages),
    )
