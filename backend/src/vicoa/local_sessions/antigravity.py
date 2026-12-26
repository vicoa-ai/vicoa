"""Antigravity CLI sessions on this machine, read from its own files.

``agy`` lists its conversations in ``conversation_summaries.db`` (the first prompt, the
folder, the last change) and logs each one's steps to
``brain/<id>/.system_generated/logs/transcript.jsonl``: a prompt, a reply with the tools
it calls, and one line per tool result. Neither says whether a person or a script
started it.
"""

from __future__ import annotations

import json
import re
import sqlite3
from collections import deque
from contextlib import closing
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import urlsplit
from urllib.request import url2pathname

from integrations.headless.antigravity.events import (
    render_tool_error,
    render_tool_header,
)
from integrations.headless.thinking import build_thinking_metadata

from .common import one_line, open_read_only, seconds, within
from .types import (
    HistoryMessage,
    LocalSession,
    LocalSessionError,
    LocalSessionNotFound,
    Transcript,
)

AGENT = "antigravity"
LABEL = "Antigravity"

#: ``transcript_full.jsonl`` is the same log with long texts left whole.
_TRANSCRIPTS = ("transcript_full.jsonl", "transcript.jsonl")

_USER_REQUEST_RE = re.compile(r"<USER_REQUEST>\n?(.*?)\n?</USER_REQUEST>", re.DOTALL)
_ID_RE = re.compile(r"^[0-9a-fA-F-]{8,64}$")


def data_dir() -> Path:
    return Path.home() / ".gemini" / "antigravity-cli"


def _transcript_path(native_id: str) -> Path | None:
    if not _ID_RE.match(native_id):
        return None
    logs = data_dir() / "brain" / native_id / ".system_generated" / "logs"
    return next((logs / name for name in _TRANSCRIPTS if (logs / name).is_file()), None)


def _summaries(native_id: str | None = None) -> list[sqlite3.Row]:
    path = data_dir() / "conversation_summaries.db"
    if not path.is_file():
        return []
    sql = """
        SELECT conversation_id, title, preview, last_modified_time, workspace_uris
        FROM conversation_summaries
        WHERE COALESCE(parent_conversation_id, '') = ''
          AND (:id IS NULL OR conversation_id = :id)
        ORDER BY last_modified_time DESC
    """
    try:
        with closing(open_read_only(path, LABEL)) as db:
            return db.execute(sql, {"id": native_id}).fetchall()
    except sqlite3.OperationalError as exc:
        raise LocalSessionError(f"Couldn't read Antigravity sessions: {exc}") from exc


def _folder(workspace_uris: object) -> str | None:
    """Vicoa adds its attachments folder as a second workspace, and ``agy`` can file a
    run with no folder under ``/``."""
    if not isinstance(workspace_uris, str):
        return None
    try:
        uris = json.loads(workspace_uris)
    except json.JSONDecodeError:
        return None
    attachments = str(Path.home() / ".vicoa" / "attachments")
    for uri in uris if isinstance(uris, list) else []:
        parsed = urlsplit(str(uri))
        path = url2pathname(parsed.path) if parsed.scheme == "file" else ""
        if path and Path(path) != Path(path).parent and not within(path, attachments):
            return path
    return None


def _entries(path: Path) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(entry, dict):
                entries.append(entry)
    return entries


def _started_at(path: Path) -> float | None:
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        try:
            first = json.loads(handle.readline())
        except json.JSONDecodeError:
            return None
    return seconds(first.get("created_at")) if isinstance(first, dict) else None


def _session_from(row: sqlite3.Row, path: Path) -> LocalSession:
    return LocalSession(
        agent=AGENT,
        native_id=row["conversation_id"],
        title=one_line(row["title"] or "")
        or one_line(row["preview"] or "")
        or "Untitled session",
        cwd=_folder(row["workspace_uris"]),
        updated_at=seconds(row["last_modified_time"]) or path.stat().st_mtime,
        created_at=_started_at(path),
    )


def list_sessions(
    *, directory: str | None = None, limit: int = 50, include_scripted: bool = False
) -> list[LocalSession]:
    """``include_scripted`` changes nothing: Antigravity doesn't record that a script
    ran a conversation."""
    sessions: list[LocalSession] = []
    for row in _summaries():
        folder = _folder(row["workspace_uris"])
        if folder is None or (directory and not within(folder, directory)):
            continue
        # A conversation opened and never written in has no transcript.
        path = _transcript_path(row["conversation_id"])
        if path is None:
            continue
        sessions.append(_session_from(row, path))
        if len(sessions) >= limit:
            break
    return sessions


def has_session(native_id: str) -> bool:
    return _transcript_path(native_id) is not None


def _arguments(call: dict[str, Any]) -> dict[str, Any]:
    """The transcript holds each value as JSON text (a path is ``"\\"/src/a.ts\\""``)."""
    raw = call.get("args")
    decoded: dict[str, Any] = {}
    for key, value in raw.items() if isinstance(raw, dict) else ():
        try:
            decoded[key] = json.loads(value) if isinstance(value, str) else value
        except json.JSONDecodeError:
            decoded[key] = value
    return decoded


def _prompt(content: str) -> str:
    """What the user typed, out of the context ``agy`` wraps around it."""
    typed = _USER_REQUEST_RE.search(content)
    return (typed.group(1) if typed else content).strip()


def convert_entries(entries: Iterable[dict[str, Any]]) -> list[HistoryMessage]:
    rows: list[HistoryMessage] = []
    unanswered_headers: deque[str] = deque()

    for entry in entries:
        at = seconds(entry.get("created_at"))
        if at is None:
            continue
        content = str(entry.get("content") or "").strip()
        if entry.get("type") == "USER_INPUT":
            unanswered_headers.clear()
            text = _prompt(content)
            if text:
                rows.append(HistoryMessage("user", text, at))
        elif entry.get("type") == "PLANNER_RESPONSE":
            unanswered_headers.clear()
            thinking = str(entry.get("thinking") or "").strip()
            if thinking:
                rows.append(
                    HistoryMessage(
                        "agent", thinking, at, build_thinking_metadata(AGENT)
                    )
                )
            if content:
                rows.append(HistoryMessage("agent", content, at))
            for call in entry.get("tool_calls") or []:
                name = str(call.get("name") or "tool")
                header = render_tool_header(name, _arguments(call))
                unanswered_headers.append(header)
                rows.append(HistoryMessage("agent", header, at))
        elif entry.get("source") == "MODEL" and unanswered_headers:
            # A tool's result. Its output is left out, as for Claude; only a failure is
            # shown.
            header = unanswered_headers.popleft()
            if entry.get("error"):
                failure = render_tool_error(header, str(entry["error"]))
                rows.append(HistoryMessage("agent", failure, at))
    return rows


def recorded_config(entries: Iterable[dict[str, Any]]) -> dict[str, str]:
    """The model of the last reply. Older versions don't record it, and none
    records the permission mode."""
    models = [entry["model"] for entry in entries if entry.get("model")]
    return {"model": str(models[-1])} if models else {}


def read_transcript(native_id: str) -> Transcript:
    path = _transcript_path(native_id)
    summary = _summaries(native_id) if path else []
    if path is None or not summary:
        raise LocalSessionNotFound(
            f"No Antigravity session {native_id} on this machine"
        )
    entries = _entries(path)
    return Transcript(
        session=_session_from(summary[0], path),
        messages=convert_entries(entries),
        config=recorded_config(entries),
    )
