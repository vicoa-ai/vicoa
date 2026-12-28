"""Reading ``message_metadata.run_with`` (``protocol/run_with.py``) in a runner, and
``new_instructions`` and ``new_memory_since`` (``protocol/agent_chat.py``), which go
with it.

A runner that does says so in its ``session_config`` (``RUN_WITH_SUPPORT``);
clients send the others the older control message.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Optional

from protocol.agent_chat import NEW_INSTRUCTIONS, NEW_MEMORY_SINCE
from protocol.run_with import setting_of

RUN_WITH_SUPPORT: Dict[str, bool] = {"takes_run_with": True}


@dataclass(frozen=True)
class RunWith:
    model: Optional[str] = None
    effort: Optional[str] = None
    agent: Optional[str] = None
    #: The agent's instructions have changed since it was told them.
    new_instructions: bool = False
    #: Its memory has: the version it knows.
    memory_since: Optional[int] = None

    @property
    def brings_news(self) -> bool:
        return self.new_instructions or self.memory_since is not None

    def then(self, later: "RunWith") -> "RunWith":
        return RunWith(
            model=later.model or self.model,
            effort=later.effort or self.effort,
            new_instructions=later.new_instructions or self.new_instructions,
            memory_since=later.memory_since
            if self.memory_since is None
            else self.memory_since,
        )


def extract_run_with(message_metadata: Any) -> Optional[RunWith]:
    since = (
        message_metadata.get(NEW_MEMORY_SINCE)
        if isinstance(message_metadata, dict)
        else None
    )
    asked = RunWith(
        model=setting_of(message_metadata, "model"),
        effort=setting_of(message_metadata, "effort"),
        agent=setting_of(message_metadata, "agent"),
        new_instructions=isinstance(message_metadata, dict)
        and message_metadata.get(NEW_INSTRUCTIONS) is True,
        memory_since=since if isinstance(since, int) else None,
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

    def compacted(self) -> None:
        """An agent's chat shortened its conversation. What it was launched with is
        still in front of it, but what it heard or wrote down since may be gone."""
        self._add_to_next_turn(RunWith(new_instructions=True))

    def _is_other_agents(self, asked: RunWith) -> bool:
        return asked.agent is not None and asked.agent != self._own_agent

    def _add_to_next_turn(self, asked: RunWith) -> None:
        if self._is_other_agents(asked):
            return
        self._next_turn = (self._next_turn or RunWith()).then(asked)


__all__ = ["RUN_WITH_SUPPORT", "RunWith", "RunWithInbox", "extract_run_with"]
