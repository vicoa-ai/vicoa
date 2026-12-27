"""Actions Codex's auto review turned down, and letting one through anyway.

``thread/approveGuardianDeniedAction`` takes Codex's own event back, whose field
names differ from the notification that reported the denial.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Dict, Mapping, Optional

from integrations.headless.codex.permission import (
    fenced,
    one_line,
    defuse_option_tags,
    script_of,
)

#: Kinds of action Codex can let through after a denial.
_APPROVABLE = ("command", "execve", "applyPatch", "networkAccess", "mcpToolCall")


@dataclass(frozen=True)
class DeniedAction:
    thread_id: str
    event: Dict[str, Any]


class AutoReviews:
    """The denials of a session, by the text of the button that allows each.

    The button's text is all that comes back, so it names the action: pressing
    the one under an old message must not let a newer action through.
    """

    def __init__(self) -> None:
        self._denied: Dict[str, DeniedAction] = {}

    def notice(self, params: Mapping[str, Any]) -> Optional[str]:
        """What to tell the user about a finished review, or None when the
        action went ahead or the user stopped it."""
        review = params.get("review") or {}
        action = params.get("action") or {}
        status = review.get("status")
        if status not in ("denied", "timedOut"):
            return None
        summary = _summary(action)
        if status == "timedOut":
            body = "Codex's auto review took too long, so this didn't run:"
        else:
            body = "Codex's auto review blocked this:"
        body += f"\n\n{fenced(summary, _language(action))}"
        if review.get("rationale"):
            body += f"\n\n**Reason:** {defuse_option_tags(str(review['rationale']))}"
        if status != "denied" or action.get("type") not in _APPROVABLE:
            return body
        label = self._remember(summary, _denied_action(params))
        return f"{body}\n\n[OPTIONS]\n1. {label}\n[/OPTIONS]"

    def denied(self, text: str) -> Optional[DeniedAction]:
        return self._denied.get(text.strip())

    def _remember(self, summary: str, denied: DeniedAction) -> str:
        base = label = f"Allow anyway: {one_line(summary)}"
        number = 1
        while label in self._denied and not _same(self._denied[label], denied):
            number += 1
            label = f"{base} ({number})"
        self._denied[label] = denied
        return label


def _same(a: DeniedAction, b: DeniedAction) -> bool:
    return (a.thread_id, a.event["action"]) == (b.thread_id, b.event["action"])


def _summary(action: Mapping[str, Any]) -> str:
    kind = action.get("type")
    if kind == "command":
        return script_of(str(action.get("command") or ""))
    if kind == "execve":
        return script_of(action.get("argv") or [str(action.get("program"))])
    if kind == "writeStdin":
        return str(action.get("stdin") or "")
    if kind == "applyPatch":
        return "Edit " + ", ".join(map(str, action.get("files") or ()))
    if kind == "networkAccess":
        return f"Connect to {action.get('host')}:{action.get('port')}"
    if kind == "mcpToolCall":
        owner = action.get("connectorName") or action.get("server")
        return f"{owner}: {action.get('toolTitle') or action.get('toolName')}"
    return str(action.get("reason") or "More access")


def _language(action: Mapping[str, Any]) -> str:
    return "bash" if action.get("type") in ("command", "execve") else ""


def _denied_action(params: Mapping[str, Any]) -> DeniedAction:
    review = params["review"]
    event = {
        "id": params.get("reviewId"),
        "target_item_id": params.get("targetItemId"),
        "turn_id": params.get("turnId") or "",
        "started_at_ms": params.get("startedAtMs") or 0,
        "completed_at_ms": params.get("completedAtMs"),
        "status": "denied",
        "risk_level": review.get("riskLevel"),
        "user_authorization": review.get("userAuthorization"),
        "rationale": review.get("rationale"),
        "decision_source": "agent",
        "action": _core_action(params["action"]),
    }
    return DeniedAction(
        thread_id=str(params.get("threadId") or ""),
        event={key: value for key, value in event.items() if value is not None},
    )


def _core_action(action: Mapping[str, Any]) -> Dict[str, Any]:
    core = {_snake(key): value for key, value in action.items()}
    for key in ("type", "source", "protocol"):
        if isinstance(core.get(key), str):
            core[key] = _snake(core[key])
    return core


def _snake(name: str) -> str:
    return re.sub(r"(?<!^)([A-Z])", r"_\1", name).lower()
