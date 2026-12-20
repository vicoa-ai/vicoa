"""When a headless wrapper should stop itself, and when it archives its session.

Archiving or closing a session from the web/app marks the row terminal and
broadcasts an ``instance-update`` frame over the session's WebSocket. The
wrapper already receives that frame (for its own status echoes); this decides
whether the frame means "you were shut down from elsewhere — exit".

Without this, archiving marked the row COMPLETED but left the agent running in
the background forever — the WebSocket migration dropped the terminate handling
the old SSE path had, which is the source of the accumulated zombie sessions.
"""

from __future__ import annotations

import logging
from typing import Any, Callable

from protocol.self_archive import (
    ARCHIVE_AFTER_TURN,
    SELF_ARCHIVE,
    SELF_ARCHIVE_AFTER_TURN,
)
from vicoa.sdk.async_client import AsyncVicoaClient
from vicoa.sdk.client import VicoaClient

logger = logging.getLogger(__name__)

#: Statuses that mean the session is over and the wrapper should exit. Mirrors
#: the backend's terminal set (shared/database/liveness.py). Kept as strings so
#: the wrapper layer doesn't depend on the DB models.
WRAPPER_STOP_STATUSES: frozenset[str] = frozenset(
    {"COMPLETED", "FAILED", "KILLED", "DISCONNECTED", "DELETED"}
)


def instance_update_requests_stop(body: Any) -> bool:
    """Whether an ``instance-update`` body means this wrapper should exit.

    The wrapper's own transitions (ACTIVE / AWAITING_INPUT, including the
    reopen it does on resume) are non-terminal, so they never trip this. Its
    own terminal echo during shutdown may — but stopping is idempotent, so a
    wrapper that's already exiting is unaffected.
    """
    if not isinstance(body, dict):
        return False
    status = str(body.get("status") or "").upper()
    return status in WRAPPER_STOP_STATUSES


ARCHIVE_AFTER_TURN_SUPPORTED: dict[str, str] = {SELF_ARCHIVE: SELF_ARCHIVE_AFTER_TURN}


class ArchiveAfterTurn:
    """The agent's request to archive its own session when the turn ends.

    The flow is in ``protocol/self_archive.py``. The wrapper feeds every
    ``instance-update`` body to :meth:`observe` and calls :meth:`archive` (or
    :meth:`archive_sync`) when a turn completes normally, before it settles the
    session on AWAITING_INPUT. A True answer means the session is archived:
    ``on_archived`` has run to stop the wrapper, and nothing else may be
    written for the turn.

    A body without the flag doesn't clear it: frames can arrive out of order,
    and the server checks again anyway.
    """

    def __init__(self, on_archived: Callable[[], None]) -> None:
        self._on_archived = on_archived
        self._requested = False

    def observe(self, body: Any) -> None:
        if not isinstance(body, dict):
            return
        metadata = body.get("instance_metadata")
        if isinstance(metadata, dict) and metadata.get(ARCHIVE_AFTER_TURN) is True:
            self._requested = True

    async def archive(self, client: AsyncVicoaClient, instance_id: str) -> bool:
        if not self._requested:
            return False
        self._requested = False
        try:
            archived = await client.archive_if_requested(instance_id)
        except Exception:
            # Broad on purpose: any failure leaves the session open, and the
            # turn must still settle as usual.
            logger.warning(
                "Couldn't archive session %s at the end of its turn",
                instance_id,
                exc_info=True,
            )
            return False
        return self._finish(archived, instance_id)

    def archive_sync(self, client: VicoaClient, instance_id: str) -> bool:
        if not self._requested:
            return False
        self._requested = False
        try:
            archived = client.archive_if_requested(instance_id)
        except Exception:
            # Broad on purpose, as in ``archive``.
            logger.warning(
                "Couldn't archive session %s at the end of its turn",
                instance_id,
                exc_info=True,
            )
            return False
        return self._finish(archived, instance_id)

    def _finish(self, archived: bool, instance_id: str) -> bool:
        if archived:
            logger.info(
                "Archived session %s at the end of its turn, as its agent asked",
                instance_id,
            )
            self._on_archived()
        return archived
