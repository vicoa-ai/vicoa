"""The Codex slash commands Vicoa carries out.

``codex app-server`` knows no slash commands: a ``/compact`` sent as a message
reaches the model as text. These have an app-server request of their own, which
the session sends instead.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Dict, Optional

COMMAND_DESCRIPTIONS: Dict[str, str] = {
    "compact": "Summarize the conversation to free up context",
    "review": "Review uncommitted changes. Pass instructions to review something else",
    "goal": (
        "Set a goal Codex keeps working towards. No argument shows it; "
        "pause, resume or clear changes it"
    ),
}

_COMMAND_RE = re.compile(rf"/({'|'.join(COMMAND_DESCRIPTIONS)})(?:\s+(.*))?", re.DOTALL)

GOAL_ACTIVE = "active"

_GOAL_STATUS_LABELS: Dict[str, str] = {
    GOAL_ACTIVE: "active",
    "paused": "paused",
    "blocked": "blocked",
    "usageLimited": "stopped at the usage limit",
    "budgetLimited": "stopped at its token budget",
    "complete": "complete",
}

_GOAL_END_NOTICES: Dict[str, str] = {
    "blocked": "Goal blocked. `/goal resume` tries again.",
    "usageLimited": "Goal stopped at the usage limit. `/goal resume` continues it.",
    "budgetLimited": "Goal stopped: its token budget is used up.",
    "complete": "Goal complete.",
}

NO_GOAL = "No goal is set. `/goal <objective>` sets one."


@dataclass(frozen=True)
class CodexCommand:
    name: str
    args: str


def parse_command(text: str) -> Optional[CodexCommand]:
    match = _COMMAND_RE.fullmatch(text.strip())
    if match is None:
        return None
    return CodexCommand(name=match.group(1), args=(match.group(2) or "").strip())


def review_target(instructions: str) -> Dict[str, str]:
    if instructions:
        return {"type": "custom", "instructions": instructions}
    return {"type": "uncommittedChanges"}


def describe_goal(goal: Dict[str, Any]) -> str:
    status = str(goal.get("status"))
    minutes = round((goal.get("timeUsedSeconds") or 0) / 60)
    return (
        f"**Goal ({_GOAL_STATUS_LABELS.get(status, status)}):** "
        f"{goal.get('objective')}\n\n"
        f"{goal.get('tokensUsed') or 0:,} tokens used, {minutes} min"
    )


def goal_end_notice(old_status: Optional[str], new_status: str) -> Optional[str]:
    if old_status != GOAL_ACTIVE:
        return None
    return _GOAL_END_NOTICES.get(new_status)
