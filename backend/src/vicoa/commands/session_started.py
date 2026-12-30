"""What ``vicoa session start`` adds when a session, not a person, runs it, and
its ``--worktree`` option."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from protocol.agent_catalog import known_agent_ids
from protocol.started_sessions import WORKTREE_REQUEST_CAPABILITY

#: An agent not listed keeps its own default; what it asks goes to the session
#: that started it.
UNATTENDED_PERMISSION_MODES: dict[str, str] = {
    "claude": "auto",
    "codex": "bypassPermissions",
    "omp": "bypassPermissions",
    "antigravity": "bypassPermissions",
    "gemini": "yolo",
}


@dataclass(frozen=True)
class RunsOn:
    """What a session runs on now."""

    agent: str
    model: str | None
    effort: str | None
    agent_profile_id: str | None


def runs_on(session: Mapping[str, Any]) -> RunsOn | None:
    """``None`` when the session didn't record its agent, as one in a terminal
    may not have."""
    config = session.get("session_config")
    if not isinstance(config, Mapping):
        config = {}

    def recorded(*keys: str) -> str | None:
        values = (config.get(key) for key in keys)
        return next((v for v in values if isinstance(v, str) and v), None)

    agent = recorded("agent")
    if agent is None:
        name = str(session.get("agent_type_name") or "").strip().lower()
        agent = name if name in known_agent_ids() else None
    if agent is None:
        return None
    profile_id = session.get("agent_profile_id")
    return RunsOn(
        agent=agent.strip().lower(),
        model=recorded("current_model", "model"),
        effort=recorded("reasoning_effort" if agent == "codex" else "thinking_effort"),
        agent_profile_id=str(profile_id) if profile_id else None,
    )


def can_start_in_new_worktree(machine: dict[str, Any]) -> bool:
    metadata = machine.get("metadata")
    capabilities = metadata.get("capabilities") if isinstance(metadata, dict) else None
    return isinstance(capabilities, list) and (
        WORKTREE_REQUEST_CAPABILITY in capabilities
    )


def worktree_setup_needs_approval(directory: str) -> bool:
    from pathlib import Path

    from vicoa.rpc.worktree_ops import _toplevel
    from vicoa.rpc.worktree_setup import read_committed_config
    from vicoa.rpc.worktree_trust import is_repo_trusted

    repo = _toplevel(Path(directory).expanduser())
    return (
        repo is not None
        and bool(read_committed_config(str(repo)).setup)
        and not is_repo_trusted(str(repo))
    )
