"""Daemon-local trust for worktree lifecycle commands.

A committed ``vicoa.json`` can carry arbitrary shell in ``worktree.setup`` /
``worktree.teardown``; a repo you cloned could ship a malicious one. Auto-running
it the moment a worktree session spawns is the hazard, so the daemon records a
per-(repo, machine) trust decision before those commands ever run.

A grant covers **the commands the user approved**, not the repo for good: it
stores a SHA-256 of the setup list and of the teardown list, and the repo stays
trusted only while its commands still hash the same. A pull that changes either
hook asks again; reformatting the JSON (spacing, a string for a one-item list)
does not, because the hash is taken over the lists as parsed.

Trust is keyed by the **source repo's absolute path** (the checkout that provided
the commands) and persisted in ``~/.vicoa/daemon_state.json`` next to the rest of
the daemon's local state — the machine, not the account, is the trust boundary,
and a decision never syncs to another device. Setup asks for the grant via the
web confirm (RPC ``worktree-trust-grant``), which shows both hooks; teardown,
which runs unattended, only fires when the repo is *already* trusted and the
teardown about to run is the approved one.
"""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any

from vicoa.machine_state import read_state_file, save_state_file

if TYPE_CHECKING:
    from protocol.worktree_config import WorktreeConfig

# Top-level (not per-base-url) map:
# ``{abs_repo_path: {"setup_sha256": <hex>, "teardown_sha256": <hex>}}``. Trust is
# a property of the checkout on disk, independent of which backend the daemon
# talks to. A grant written before trust followed the commands is a bare
# ``True``: it names no commands, so it reads as untrusted and the repo asks once
# more.
_TRUST_KEY = "worktree_trust"


def _state_path() -> Path:
    """The daemon state file, resolved at call time so a redirected HOME (tests)
    is honored — matching ``worktree_paths.workspaces_root``, not the import-time
    ``machine_state.STATE_PATH`` constant."""
    return Path.home() / ".vicoa" / "daemon_state.json"


def _canonical(repo_dir: str) -> str:
    return str(Path(os.path.expanduser(repo_dir)).resolve())


def commands_sha256(commands: Sequence[str]) -> str:
    """SHA-256 of one hook's command list as parsed: any change to a command or
    to their order changes it, the file's formatting does not."""
    encoded = json.dumps(list(commands), ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _grant_for(repo_dir: str, state_path: Path | None) -> dict[str, Any] | None:
    trust = read_state_file(state_path or _state_path()).get(_TRUST_KEY)
    if not isinstance(trust, dict):
        return None
    grant = trust.get(_canonical(repo_dir))
    return grant if isinstance(grant, dict) else None


def trusted_commands(
    repo_dir: str, state_path: Path | None = None
) -> WorktreeConfig | None:
    """The repo's worktree commands as they are now, when the user approved
    exactly these on this machine; ``None`` otherwise (never approved, approved
    before trust followed the commands, or changed since).

    Callers run what this returns rather than reading the file again, so what
    runs is what was checked.
    """
    if not repo_dir:
        return None
    grant = _grant_for(repo_dir, state_path)
    if grant is None:
        return None
    from vicoa.rpc.worktree_setup import read_committed_config

    current = read_committed_config(repo_dir)
    if grant.get("setup_sha256") != commands_sha256(current.setup):
        return None
    if grant.get("teardown_sha256") != commands_sha256(current.teardown):
        return None
    return current


def is_repo_trusted(repo_dir: str, state_path: Path | None = None) -> bool:
    """Whether the user approved this repo's lifecycle commands as they are now."""
    return trusted_commands(repo_dir, state_path) is not None


def is_teardown_trusted(
    repo_dir: str, teardown: Sequence[str], state_path: Path | None = None
) -> bool:
    """Whether ``teardown`` may run unattended for a worktree of ``repo_dir``.

    ``teardown`` is the list about to run, read from the worktree being removed,
    which can differ from the source repo's (an edit on the worktree's branch).
    It must be the approved teardown, and the source repo must still be trusted.
    """
    trusted = trusted_commands(repo_dir, state_path)
    return trusted is not None and list(teardown) == trusted.teardown


def grant_repo_trust(
    repo_dir: str,
    state_path: Path | None = None,
    *,
    setup_commands: Sequence[str] | None = None,
    teardown_commands: Sequence[str] | None = None,
) -> None:
    """Persist a trust grant for ``repo_dir``'s worktree commands.

    ``setup_commands`` / ``teardown_commands`` are the lists the user was shown
    (the app's confirm); the grant covers those, so a repo edited after the
    confirm simply asks again. A hook not given (an older client, the CLI, where
    the user trusts what is on disk) is read from the repo now.
    """
    if not repo_dir:
        return
    setup: Sequence[str]
    teardown: Sequence[str]
    if setup_commands is not None and teardown_commands is not None:
        setup, teardown = setup_commands, teardown_commands
    else:
        from vicoa.rpc.worktree_setup import read_committed_config

        current = read_committed_config(repo_dir)
        setup = current.setup if setup_commands is None else setup_commands
        teardown = current.teardown if teardown_commands is None else teardown_commands
    path = state_path or _state_path()
    state = read_state_file(path)
    trust = state.get(_TRUST_KEY)
    if not isinstance(trust, dict):
        trust = {}
    trust[_canonical(repo_dir)] = {
        "setup_sha256": commands_sha256(setup),
        "teardown_sha256": commands_sha256(teardown),
    }
    state[_TRUST_KEY] = trust
    save_state_file(state, path)
