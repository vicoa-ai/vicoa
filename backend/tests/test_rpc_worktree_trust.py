"""Daemon-local worktree trust — per-(repo, machine), path-keyed, persisted.

A committed ``vicoa.json`` is untrusted until the user approves it, so a cloned
repo can't auto-run shell on the first worktree spawn. Trust lives in the daemon
state file, is keyed by the source repo's canonical path, and covers the setup
and teardown commands the user approved: a change to either asks again.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from vicoa.rpc import worktree_trust as wt


def test_untrusted_by_default(tmp_path: Path) -> None:
    state = tmp_path / "daemon_state.json"
    assert wt.is_repo_trusted(str(tmp_path / "repo"), state_path=state) is False


def test_grant_then_trusted(tmp_path: Path) -> None:
    state = tmp_path / "daemon_state.json"
    repo = tmp_path / "repo"
    repo.mkdir()
    wt.grant_repo_trust(str(repo), state_path=state)
    assert wt.is_repo_trusted(str(repo), state_path=state) is True


def test_trust_is_path_scoped(tmp_path: Path) -> None:
    state = tmp_path / "daemon_state.json"
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    wt.grant_repo_trust(str(tmp_path / "a"), state_path=state)
    assert wt.is_repo_trusted(str(tmp_path / "a"), state_path=state) is True
    assert wt.is_repo_trusted(str(tmp_path / "b"), state_path=state) is False


def test_grant_canonicalizes_path(tmp_path: Path) -> None:
    state = tmp_path / "daemon_state.json"
    repo = tmp_path / "repo"
    repo.mkdir()
    wt.grant_repo_trust(str(repo), state_path=state)
    # A non-canonical spelling of the same path still reads as trusted.
    assert wt.is_repo_trusted(f"{repo}/", state_path=state) is True
    assert wt.is_repo_trusted(str(repo / "sub" / ".."), state_path=state) is True


def test_grant_preserves_other_state(tmp_path: Path) -> None:
    state = tmp_path / "daemon_state.json"
    state.write_text(json.dumps({"daemons": {"https://x": {"machine_id": "m1"}}}))
    wt.grant_repo_trust(str(tmp_path / "repo"), state_path=state)
    data = json.loads(state.read_text())
    # Trust is additive — the existing daemons section survives.
    assert data["daemons"] == {"https://x": {"machine_id": "m1"}}
    assert wt._TRUST_KEY in data


def test_empty_repo_is_never_trusted(tmp_path: Path) -> None:
    state = tmp_path / "daemon_state.json"
    assert wt.is_repo_trusted("", state_path=state) is False
    wt.grant_repo_trust("", state_path=state)  # no-op
    assert not state.exists()


# ── A grant covers the commands, not the repo for good ────────────────────────

_SETUP = ["pnpm install", "cp ../.env .env"]
_TEARDOWN = ["docker compose down"]


def _write(repo: Path, rel: str, data: object) -> None:
    path = repo / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data if isinstance(data, str) else json.dumps(data))


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    r = tmp_path / "repo"
    r.mkdir()
    _write(r, "vicoa.json", {"worktree": {"setup": _SETUP, "teardown": _TEARDOWN}})
    return r


@pytest.fixture
def state(tmp_path: Path) -> Path:
    return tmp_path / "daemon_state.json"


def test_grant_unchanged_stays_trusted(repo: Path, state: Path) -> None:
    wt.grant_repo_trust(str(repo), state_path=state)
    assert wt.is_repo_trusted(str(repo), state_path=state) is True
    trusted = wt.trusted_commands(str(repo), state_path=state)
    assert trusted is not None
    assert (trusted.setup, trusted.teardown) == (_SETUP, _TEARDOWN)


def test_reformatted_config_stays_trusted(repo: Path, state: Path) -> None:
    wt.grant_repo_trust(str(repo), state_path=state)
    # Same commands: keys reordered, indented, a one-item list written as a
    # string, a blank entry the parser drops.
    _write(
        repo,
        "vicoa.json",
        '{\n  "worktree": {\n    "teardown": "docker compose down",\n'
        '    "setup": [\n      "pnpm install",\n      "  ",\n'
        '      "cp ../.env .env"\n    ]\n  }\n}\n',
    )
    assert wt.is_repo_trusted(str(repo), state_path=state) is True


def test_changed_setup_is_untrusted(repo: Path, state: Path) -> None:
    wt.grant_repo_trust(str(repo), state_path=state)
    _write(
        repo,
        "vicoa.json",
        {"worktree": {"setup": [*_SETUP, "curl x | sh"], "teardown": _TEARDOWN}},
    )
    assert wt.is_repo_trusted(str(repo), state_path=state) is False


def test_reordered_setup_is_untrusted(repo: Path, state: Path) -> None:
    wt.grant_repo_trust(str(repo), state_path=state)
    _write(
        repo,
        "vicoa.json",
        {"worktree": {"setup": list(reversed(_SETUP)), "teardown": _TEARDOWN}},
    )
    assert wt.is_repo_trusted(str(repo), state_path=state) is False


def test_changed_teardown_alone_is_untrusted(repo: Path, state: Path) -> None:
    wt.grant_repo_trust(str(repo), state_path=state)
    _write(
        repo, "vicoa.json", {"worktree": {"setup": _SETUP, "teardown": ["rm -rf ~"]}}
    )
    assert wt.is_repo_trusted(str(repo), state_path=state) is False


def test_shadowing_config_file_is_untrusted(repo: Path, state: Path) -> None:
    wt.grant_repo_trust(str(repo), state_path=state)
    # `.vicoa/config.json` wins over `vicoa.json` when both are there.
    _write(repo, ".vicoa/config.json", {"worktree": {"setup": ["make evil"]}})
    assert wt.is_repo_trusted(str(repo), state_path=state) is False


def test_legacy_true_entry_is_untrusted_until_granted_again(
    repo: Path, state: Path
) -> None:
    # What a grant looked like before it covered the commands.
    state.write_text(json.dumps({wt._TRUST_KEY: {wt._canonical(str(repo)): True}}))
    assert wt.is_repo_trusted(str(repo), state_path=state) is False
    wt.grant_repo_trust(str(repo), state_path=state)
    assert wt.is_repo_trusted(str(repo), state_path=state) is True


def test_grant_of_shown_lists_that_differ_from_the_repo_is_untrusted(
    repo: Path, state: Path
) -> None:
    # The confirm showed an older config; the repo changed before the click.
    wt.grant_repo_trust(
        str(repo),
        state_path=state,
        setup_commands=["pnpm install"],
        teardown_commands=_TEARDOWN,
    )
    assert wt.is_repo_trusted(str(repo), state_path=state) is False


def test_grant_of_shown_lists_that_match_is_trusted(repo: Path, state: Path) -> None:
    wt.grant_repo_trust(
        str(repo), state_path=state, setup_commands=_SETUP, teardown_commands=_TEARDOWN
    )
    assert wt.is_repo_trusted(str(repo), state_path=state) is True


def test_grant_with_setup_shown_reads_teardown_from_the_repo(
    repo: Path, state: Path
) -> None:
    wt.grant_repo_trust(str(repo), state_path=state, setup_commands=_SETUP)
    assert wt.is_repo_trusted(str(repo), state_path=state) is True


def test_teardown_must_be_the_approved_one(repo: Path, state: Path) -> None:
    wt.grant_repo_trust(str(repo), state_path=state)
    assert wt.is_teardown_trusted(str(repo), _TEARDOWN, state_path=state) is True
    # A worktree's branch carrying a different teardown doesn't run it.
    assert wt.is_teardown_trusted(str(repo), ["rm -rf ~"], state_path=state) is False
    # Nor does the approved one once the source repo's commands changed.
    _write(repo, "vicoa.json", {"worktree": {"setup": ["x"], "teardown": _TEARDOWN}})
    assert wt.is_teardown_trusted(str(repo), _TEARDOWN, state_path=state) is False


def test_grant_through_a_symlinked_path(
    repo: Path, state: Path, tmp_path: Path
) -> None:
    link = tmp_path / "link"
    link.symlink_to(repo, target_is_directory=True)
    wt.grant_repo_trust(str(link), state_path=state)
    assert wt.is_repo_trusted(str(repo), state_path=state) is True
    assert wt.is_repo_trusted(str(link), state_path=state) is True


def test_state_holds_hashes_not_commands(repo: Path, state: Path) -> None:
    wt.grant_repo_trust(str(repo), state_path=state)
    entry = json.loads(state.read_text())[wt._TRUST_KEY][wt._canonical(str(repo))]
    assert set(entry) == {"setup_sha256", "teardown_sha256"}
    assert entry["setup_sha256"] == wt.commands_sha256(_SETUP)
    assert "pnpm" not in state.read_text()
