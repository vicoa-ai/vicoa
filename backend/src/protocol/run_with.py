"""``message_metadata.run_with``: what a user message asks to run with.

``agent`` (a catalog id), ``model``, ``effort`` and ``mode`` name the settings to
change, ``replaces`` the values they had. ``failed`` is written by the server when
the agent asked for couldn't be started: nothing answers that message.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

RUN_WITH: Final = "run_with"
FAILED: Final = "failed"


def run_with_of(message_metadata: object) -> Mapping[str, Any]:
    raw = (
        message_metadata.get(RUN_WITH)
        if isinstance(message_metadata, Mapping)
        else None
    )
    return raw if isinstance(raw, Mapping) else {}


def setting_of(message_metadata: object, name: str) -> str | None:
    value = run_with_of(message_metadata).get(name)
    return value if isinstance(value, str) and value else None


def switch_failed(message_metadata: object) -> bool:
    return bool(run_with_of(message_metadata).get(FAILED))
