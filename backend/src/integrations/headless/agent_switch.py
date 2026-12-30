"""A runner's part in an agent switch (``protocol/agent_switch.py``).

The runner that has the session calls ``hand_over`` when it comes to a message for
another agent. The one launched to answer it finds ``take_over_token()``, brings its
engine up, and calls ``take_over``.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from protocol.agent_switch import SWITCH_LIMIT_SECONDS, TAKE_OVER_TOKEN_ENV
from protocol.run_with import RUN_WITH
from vicoa.sdk.async_client import AsyncVicoaClient
from vicoa.sdk.client import VicoaClient
from vicoa.sdk.exceptions import APIError, AuthenticationError
from vicoa.standby import StandbyDiscarded

logger = logging.getLogger(__name__)

_POLL_SECONDS = 1.0
_CONFLICT = 409


@dataclass
class Handoff:
    """What a runner that took a session over starts with; empty for any other."""

    history: Optional[str] = None
    #: ``new-message`` bodies to answer, in order.
    messages: List[Dict[str, Any]] = field(default_factory=list)

    def tell(self, note: str) -> None:
        self.history = f"{self.history}\n\n{note}" if self.history else note

    def prepend_history(self, prompt: str) -> str:
        if self.history is None or prompt.lstrip().startswith("/"):
            return prompt
        history, self.history = self.history, None
        return f"{history}\n\n{prompt}" if prompt else history


def take_over_token() -> Optional[str]:
    """Popped, so that nothing the agent starts inherits it."""
    return os.environ.pop(TAKE_OVER_TOKEN_ENV, None)


async def take_over(
    client: AsyncVicoaClient,
    session_id: str,
    token: str,
    *,
    agent_type: str,
    session_config: Dict[str, Any],
    remembers: bool,
) -> Handoff:
    """``remembers``: the agent restored the conversation it had in this session.

    Raises ``StandbyDiscarded`` when the switch is over: there is nothing to run.
    """
    try:
        given = await client.take_over_session(
            session_id,
            token,
            agent_type=agent_type,
            session_config=session_config,
            remembers=remembers,
        )
    except APIError as exc:
        raise _discarded(exc) from exc
    return _handoff(given)


def take_over_blocking(
    client: VicoaClient,
    session_id: str,
    token: str,
    *,
    agent_type: str,
    session_config: Dict[str, Any],
    remembers: bool,
) -> Handoff:
    try:
        given = client.take_over_session(
            session_id,
            token,
            agent_type=agent_type,
            session_config=session_config,
            remembers=remembers,
        )
    except APIError as exc:
        raise _discarded(exc) from exc
    return _handoff(given)


def _discarded(exc: APIError) -> Exception:
    return StandbyDiscarded() if exc.status_code == _CONFLICT else exc


def _handoff(given: Dict[str, Any]) -> Handoff:
    messages: List[Dict[str, Any]] = given.get("messages") or []
    if messages:
        # It was launched with what the first one asks for.
        first = messages[0]
        metadata = first.get("message_metadata") or {}
        messages[0] = {
            **first,
            "message_metadata": {k: v for k, v in metadata.items() if k != RUN_WITH},
        }
    return Handoff(history=given.get("history") or None, messages=messages)


class _Wait:
    def __init__(self) -> None:
        # The server gives up first, and says why in the chat.
        self._until = time.monotonic() + SWITCH_LIMIT_SECONDS + 15.0

    def settled(self, state: Optional[str]) -> Optional[bool]:
        if state == "done":
            return True
        if state == "failed" or time.monotonic() > self._until:
            return False
        return None


async def hand_over(client: AsyncVicoaClient, session_id: str, message_id: str) -> bool:
    """Have the agent ``message_id`` asks for take the session over.

    True: it has, and this runner must stop without ending the session. False: it
    couldn't start, the chat says why, and the message is not to be answered.
    """
    wait = _Wait()
    while True:
        state: Optional[str] = None
        try:
            state = await client.switch_agent(session_id, message_id)
        except AuthenticationError:
            raise
        except Exception as exc:  # noqa: BLE001 - the next try may get through
            logger.warning("agent switch: asking the server failed: %s", exc)
        settled = wait.settled(state)
        if settled is not None:
            return settled
        await asyncio.sleep(_POLL_SECONDS)


def hand_over_blocking(client: VicoaClient, session_id: str, message_id: str) -> bool:
    wait = _Wait()
    while True:
        state: Optional[str] = None
        try:
            state = client.switch_agent(session_id, message_id)
        except AuthenticationError:
            raise
        except Exception as exc:  # noqa: BLE001 - the next try may get through
            logger.warning("agent switch: asking the server failed: %s", exc)
        settled = wait.settled(state)
        if settled is not None:
            return settled
        time.sleep(_POLL_SECONDS)
