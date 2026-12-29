"""Marks the message an agent leaves when it can't work because it isn't signed in.

The dashboard draws a Sign in button under a message with ``sign_in`` in its
metadata. The text stays the agent's own, for clients that don't know the key.
"""

from __future__ import annotations

from typing import Any, Mapping, Optional

#: Where Claude's key comes from (``apiKeySource`` in its ``init``) when signing
#: in replaces it. Any other source is a key set outside Claude, which wins over
#: a sign-in.
_CLAUDE_SIGN_IN_KEY_SOURCES = (None, "none", "/login managed key")

#: "…: OAuth session expired and could not be refreshed" starts like this. Its
#: error code is unconfirmed, so the words count too.
_CLAUDE_AUTH_FAILURE = "Failed to authenticate"

_ANTIGRAVITY_SIGNED_OUT = (
    "authentication required",
    "authentication failed",
    "not authenticated",
    "not signed in",
    "sign in",
)


def build_sign_in_metadata(agent: str) -> dict[str, Any]:
    """``agent`` is the catalog id, which is what the daemon signs in by."""
    return {"sign_in": {"agent": agent}}


def claude_needs_sign_in(
    text: str, error: Optional[str], api_key_source: Optional[str]
) -> bool:
    failed = error == "authentication_failed" or text.startswith(_CLAUDE_AUTH_FAILURE)
    return failed and api_key_source in _CLAUDE_SIGN_IN_KEY_SOURCES


def codex_needs_sign_in(error: Mapping[str, Any]) -> bool:
    """``codexErrorInfo`` is ``"unauthorized"``, or names the failed request:
    ``{"httpConnectionFailed": {"httpStatusCode": 401}}``."""
    info = error.get("codexErrorInfo")
    if isinstance(info, dict):
        return any(
            isinstance(detail, dict) and detail.get("httpStatusCode") == 401
            for detail in info.values()
        )
    return info == "unauthorized"


def antigravity_needs_sign_in(text: str) -> bool:
    lowered = text.lower()
    return any(phrase in lowered for phrase in _ANTIGRAVITY_SIGNED_OUT)


__all__ = [
    "antigravity_needs_sign_in",
    "build_sign_in_metadata",
    "claude_needs_sign_in",
    "codex_needs_sign_in",
]
