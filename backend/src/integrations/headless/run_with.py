"""Reading ``message_metadata.run_with`` (``protocol/run_with.py``) in a runner.

A runner that does says so in its ``session_config`` (``RUN_WITH_SUPPORT``);
clients send the others the older control message.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Optional

from protocol.run_with import setting_of

RUN_WITH_SUPPORT: Dict[str, bool] = {"takes_run_with": True}


@dataclass(frozen=True)
class RunWith:
    model: Optional[str] = None
    effort: Optional[str] = None
    agent: Optional[str] = None

    def then(self, later: "RunWith") -> "RunWith":
        return RunWith(later.model or self.model, later.effort or self.effort)


def extract_run_with(message_metadata: Any) -> Optional[RunWith]:
    asked = RunWith(
        model=setting_of(message_metadata, "model"),
        effort=setting_of(message_metadata, "effort"),
        agent=setting_of(message_metadata, "agent"),
    )
    return asked if asked != RunWith() else None


class RunWithInbox:
    """What the waiting messages ask to run with, by message id.

    Kept beside a runner's queue rather than in it, so a message can be
    answered, steered or cancelled without each of those paths knowing.
    """

    def __init__(self, own_agent: str = "") -> None:
        self._own_agent = own_agent
        self._waiting: Dict[str, RunWith] = {}
        self._next_turn: Optional[RunWith] = None

    def note(self, message_id: Any, message_metadata: Any) -> None:
        asked = extract_run_with(message_metadata)
        if asked is None:
            return
        if message_id:
            self._waiting[str(message_id)] = asked
        else:
            self._add_to_next_turn(asked)

    def starts_own_turn(self, message_id: Optional[str]) -> bool:
        """Messages queued before this one must not run with what it asks for."""
        return message_id in self._waiting

    def wants_other_agent(self, message_id: Optional[str]) -> bool:
        asked = self._waiting.get(message_id) if message_id else None
        return asked is not None and self._is_other_agents(asked)

    def used_mid_turn(self, message_id: Optional[str]) -> None:
        """Steered in, or the answer to a question: what it asks for waits for the
        next turn."""
        asked = self._waiting.pop(message_id, None) if message_id else None
        if asked is not None:
            self._add_to_next_turn(asked)

    def drop(self, message_id: Optional[str]) -> None:
        if message_id:
            self._waiting.pop(message_id, None)

    def take_for_turn(self, message_id: Optional[str]) -> Optional[RunWith]:
        self.used_mid_turn(message_id)
        asked, self._next_turn = self._next_turn, None
        return asked

    def _is_other_agents(self, asked: RunWith) -> bool:
        return asked.agent is not None and asked.agent != self._own_agent

    def _add_to_next_turn(self, asked: RunWith) -> None:
        if self._is_other_agents(asked):
            return
        self._next_turn = (self._next_turn or RunWith()).then(asked)


__all__ = ["RUN_WITH_SUPPORT", "RunWith", "RunWithInbox", "extract_run_with"]
