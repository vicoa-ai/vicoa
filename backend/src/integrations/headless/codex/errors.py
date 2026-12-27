"""What the chat says when a codex model request fails."""

from __future__ import annotations

from typing import Any, Mapping, Optional
from urllib.parse import urlsplit

RETRY_NOTICE = "The model request failed. Codex is retrying."


def custom_model_server(
    provider: Optional[str], config: Mapping[str, Any]
) -> Optional[str]:
    """``host:port`` of the user's own model server, from the ``config`` of
    codex's ``config/read``. ``provider`` is the thread's ``modelProvider``."""
    if provider in (None, "openai"):
        base_url = config.get("openai_base_url")
    else:
        entry = (config.get("model_providers") or {}).get(provider) or {}
        base_url = entry.get("base_url")
    if not isinstance(base_url, str):
        return None
    # The part before "@" can hold a password.
    return urlsplit(base_url).netloc.rpartition("@")[2] or None


def model_server_note(server: str) -> str:
    return f"Codex is using the model server `{server}`, set in your Codex config."
