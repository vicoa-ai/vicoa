"""What ``vicoa session start`` adds when a session, not a person, runs it, and
its ``--worktree`` option."""

from __future__ import annotations

from typing import Any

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
