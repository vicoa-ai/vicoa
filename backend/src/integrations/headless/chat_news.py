"""Telling the agent of a running chat what changed since it was launched
(``protocol/agent_chat.py``), for agents that are given their instructions once.
"""

from __future__ import annotations

import logging
from typing import Optional

from integrations.headless.agent_switch import Handoff
from integrations.headless.run_with import RunWith
from vicoa.sdk.async_client import AsyncVicoaClient
from vicoa.sdk.client import VicoaClient

logger = logging.getLogger(__name__)

_FAILED = "Failed to fetch what changed for the agent"

NEW_INSTRUCTIONS_BRIEF = """\
[From Vicoa: your instructions were changed after this session started. They \
replace the ones you were given then. Go by them from here on; there is no need to \
mention it.]

{instructions}

[End of your instructions. The user's message follows.]\
"""

MEMORY_CHANGES_BRIEF = """\
[From Vicoa: your memory was changed outside this conversation. Like the rest of it, \
these are notes to consult; there is no need to mention it.]

{changes}

[The user's message follows.]\
"""


async def tell_news(
    client: Optional[AsyncVicoaClient],
    session_id: Optional[str],
    run_with: RunWith,
    handoff: Handoff,
) -> Optional[str]:
    """Put what the agent doesn't know yet in front of its next prompt.

    Returns its instructions when they were replaced, for when it is launched again.
    When they can't be fetched the message is answered by what it was told before.
    """
    if client is None or not session_id:
        return None
    try:
        if run_with.new_instructions:
            return _replaced(handoff, await client.session_instructions(session_id))
        if run_with.memory_since is not None:
            since = run_with.memory_since
            _changed(handoff, await client.memory_changes(session_id, since))
    except Exception:
        logger.warning(_FAILED, exc_info=True)
    return None


def tell_news_blocking(
    client: Optional[VicoaClient],
    session_id: Optional[str],
    run_with: RunWith,
    handoff: Handoff,
) -> Optional[str]:
    """Sync twin of ``tell_news``."""
    if client is None or not session_id:
        return None
    try:
        if run_with.new_instructions:
            return _replaced(handoff, client.session_instructions(session_id))
        if run_with.memory_since is not None:
            _changed(handoff, client.memory_changes(session_id, run_with.memory_since))
    except Exception:
        logger.warning(_FAILED, exc_info=True)
    return None


def _replaced(handoff: Handoff, instructions: Optional[str]) -> Optional[str]:
    if instructions:
        handoff.tell(NEW_INSTRUCTIONS_BRIEF.format(instructions=instructions))
    return instructions


def _changed(handoff: Handoff, changes: Optional[str]) -> None:
    if changes:
        handoff.tell(MEMORY_CHANGES_BRIEF.format(changes=changes))
