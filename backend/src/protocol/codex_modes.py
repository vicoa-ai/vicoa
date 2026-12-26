"""The ``permission_mode`` ids of a Codex session.

They name the choices in Codex's own permissions menu, plus the profiles a user
defines in ``config.toml``. Clients, the daemon and the CLI share them; what
each one sets in Codex is in ``integrations/headless/codex/permission_modes.py``.
"""

from __future__ import annotations

import re

#: What Codex starts with here: the permissions set in ``config.toml``, or
#: "Ask for approval" when it sets none.
DEFAULT = "default"
#: "Ask for approval" on a machine where ``default`` follows ``config.toml``.
ASK = "ask"
AUTO = "auto"
FULL_ACCESS = "bypassPermissions"
READ_ONLY = "readOnly"

_PROFILE_PREFIX = "profile:"
_PROFILE_RE = re.compile(r"profile:[^:\s][^\s]{0,119}")

LABELS: dict[str, str] = {
    ASK: "Ask for approval",
    AUTO: "Approve for me",
    FULL_ACCESS: "Full Access",
    READ_ONLY: "Read Only",
}


def profile_mode(profile_id: str) -> str:
    """The mode id of a user-defined Codex permission profile."""
    return _PROFILE_PREFIX + profile_id


def profile_id(mode: str) -> str | None:
    """The Codex profile a mode id names, or None for the built-in modes."""
    return mode.removeprefix(_PROFILE_PREFIX) if _PROFILE_RE.fullmatch(mode) else None


def is_codex_mode(value: str) -> bool:
    return value == DEFAULT or value in LABELS or profile_id(value) is not None
