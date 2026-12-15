"""Which agent a list of slash commands belongs to.

Clients of ``/commands`` name an agent by its catalog id (``copilot``) or by the
display name its sessions are registered under ("Copilot CLI"). Both mean one
stored list, kept under the catalog id.
"""

from __future__ import annotations

from protocol.agent_catalog import AGENT_CATALOG

MAX_COMMAND_AGENT_LENGTH = 50

#: Any agent can be given any display name, so only the exact id may replace a
#: list scanned from the machine's command and skill folders.
FOLDER_SCANNED_AGENTS = frozenset({"claude", "codex"})

#: Display names of built-in agents that aren't their catalog label.
CLI_DISPLAY_NAMES = {
    "Copilot CLI": "copilot",
    "Gemini CLI": "gemini",
    "Kimi CLI": "kimi",
}


def _squash(name: str) -> str:
    return "".join(char for char in name.lower() if char.isalnum())


_CATALOG_AGENTS = (*AGENT_CATALOG["agents"], *AGENT_CATALOG["acp_catalog"])

_AGENT_BY_SQUASHED_NAME: dict[str, str] = {
    _squash(name): agent_id
    for name, agent_id in (
        *((agent["id"], agent["id"]) for agent in _CATALOG_AGENTS),
        *((agent["label"], agent["id"]) for agent in _CATALOG_AGENTS),
        *CLI_DISPLAY_NAMES.items(),
    )
}


def command_agent_key(name: str) -> str:
    """The catalog id for any spelling of a catalog agent, else ``name`` trimmed
    and lower-cased.
    """
    return _AGENT_BY_SQUASHED_NAME.get(_squash(name)) or name.strip().lower()


def command_agent_key_for_sync(name: str) -> str:
    """Like :func:`command_agent_key`, but raises ``ValueError`` for a name that
    may not replace a stored list.
    """
    key = command_agent_key(name)
    if not key:
        raise ValueError("agent type must not be empty")
    if len(key) > MAX_COMMAND_AGENT_LENGTH:
        raise ValueError(
            f"agent type must be at most {MAX_COMMAND_AGENT_LENGTH} characters"
        )
    if key in FOLDER_SCANNED_AGENTS and name != key:
        raise ValueError(f"use the exact agent type '{key}' to replace its commands")
    return key
