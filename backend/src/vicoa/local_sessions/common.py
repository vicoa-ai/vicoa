from __future__ import annotations

import os
import sqlite3
from datetime import datetime
from pathlib import Path

from .types import LocalSessionError


def within(cwd: str | None, directory: str) -> bool:
    if not cwd:
        return False
    root = os.path.realpath(os.path.expanduser(directory)).rstrip(os.sep)
    path = os.path.realpath(cwd).rstrip(os.sep)
    return path == root or path.startswith(root + os.sep)


def one_line(text: str, limit: int = 200) -> str:
    first = next((line.strip() for line in text.splitlines() if line.strip()), "")
    return first if len(first) <= limit else first[: limit - 1].rstrip() + "…"


def seconds(iso_time: object) -> float | None:
    """An ISO 8601 time as epoch seconds, ``None`` for anything else."""
    if not isinstance(iso_time, str) or not iso_time:
        return None
    try:
        return datetime.fromisoformat(iso_time.replace("Z", "+00:00")).timestamp()
    except (ValueError, OverflowError):
        return None


def image_note(count: int) -> str:
    """What stands for a prompt that was only images."""
    return "[Image]" if count == 1 else f"[{count} images]"


def open_read_only(path: Path, label: str) -> sqlite3.Connection:
    try:
        db = sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=5)
    except sqlite3.Error as exc:
        raise LocalSessionError(f"Couldn't read {label} sessions: {exc}") from exc
    db.row_factory = sqlite3.Row
    return db
