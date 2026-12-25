"""One id per Codex item, so sending it again doesn't store it again."""

from __future__ import annotations

import uuid
from typing import Optional


def message_id_for(
    instance_id: str,
    thread_id: Optional[str],
    turn_id: Optional[str],
    item_id: Optional[str],
    content: str,
) -> Optional[str]:
    """The content is part of the id because a model server set in the user's
    Codex config names the items, and may use one name for different messages.
    """
    if not item_id:
        return None
    key = "\n".join(
        ("codex", instance_id, thread_id or "", turn_id or "", item_id, content)
    )
    return str(uuid.uuid5(uuid.NAMESPACE_OID, key))
