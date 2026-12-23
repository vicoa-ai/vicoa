"""Agent CLI versions and updates: what is asked, what is offered, what an update reports."""

from __future__ import annotations

import os
import stat
import sys
import threading
import time
from pathlib import Path
from typing import Any, Optional

import pytest

from vicoa.rpc import agent_updates as au
from vicoa.rpc.agent_updates import AgentUpdates, is_newer, parse_version, release_url

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="the fake CLIs are shell scripts"
)


def _cli(path: Path, version: str, update: str = "exit 0") -> Path:
    """A CLI that answers ``--version`` from a file next to it, counts the
    asks, and runs ``update`` for anything else."""
    path.parent.mkdir(parents=True, exist_ok=True)
    (path.parent / "version").write_text(version)
    path.write_text(
        "#!/bin/sh\n"
        'here=$(dirname "$0")\n'
        'if [ "$1" = --version ]; then echo asked >>"$here/asked"; cat "$here/version"; exit 0; fi\n'
        f"{update}\n"
    )
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


class _Harness:
    def __init__(self, binary: Optional[Path], release: Optional[str]) -> None:
        self.binary = binary
        self.release = release
        self.fetched: list[str] = []
        self.updated = threading.Event()
        self.ours = False
        self.now = 1000.0
        self.updates = AgentUpdates(
            binary_for=lambda _agent: str(self.binary) if self.binary else None,
            env_for=lambda _agent, _binary: {"PATH": os.environ["PATH"]},
            ships_with_vicoa=lambda _path: self.ours,
            on_updated=lambda _agent: self.updated.set(),
            fetch=self._fetch,
            clock=lambda: self.now,
        )

    def _fetch(self, url: str) -> Optional[str]:
        self.fetched.append(url)
        return self.release

    def finished(self, agent: str) -> dict[str, Any]:
        assert self.updated.wait(10)
        for _ in range(200):
            status = self.updates.status(agent)
            if status["update"]["phase"] != "running":
                return status
            time.sleep(0.01)
        raise AssertionError("the update never finished")


@pytest.mark.parametrize(
    ("output", "version"),
    [
        ("2.1.353 (Claude Code)", "2.1.353"),
        ("codex-cli 0.176.0", "0.176.0"),
        ("omp/18.1.10", "18.1.10"),
        ("GitHub Copilot CLI 1.0.124. Run 'copilot update'", "1.0.124"),
        ("2026.07.16-899851b", "2026.07.16-899851b"),
        ("v0.180.0-alpha.2", "0.180.0-alpha.2"),
        ("no version here", None),
    ],
)
def test_parse_version(output: str, version: Optional[str]) -> None:
    assert parse_version(output) == version


def test_is_newer_compares_numbers_and_puts_a_prerelease_first() -> None:
    assert is_newer("0.180.0", "0.99.9")
    assert is_newer("1.0.0", "1.0.0-beta.2")
    assert not is_newer("1.0.0-beta.2", "1.0.0")
    assert not is_newer("1.0.0", "1.0.0")
    assert not is_newer("1.0.0", "1.0.1")


def test_status_offers_only_a_newer_release(tmp_path: Path) -> None:
    h = _Harness(_cli(tmp_path / "codex", "codex-cli 0.176.0"), "0.180.0")
    assert h.updates.status("codex") == {"version": "0.176.0", "latest": "0.180.0"}
    assert h.fetched == ["https://registry.npmjs.org/@openai/codex/latest"]

    same = _Harness(h.binary, "0.176.0")
    assert same.updates.status("codex") == {"version": "0.176.0"}
    offline = _Harness(h.binary, None)
    assert offline.updates.status("codex") == {"version": "0.176.0"}


def test_an_agent_without_an_updater_or_a_cli(tmp_path: Path) -> None:
    h = _Harness(_cli(tmp_path / "kimi", "0.38.0"), "9.9.9")
    assert h.updates.status("kimi") == {"version": "0.38.0"}
    assert h.fetched == []
    assert "error" in h.updates.start("kimi")
    h.binary = None
    assert h.updates.status("codex") == {}


def test_vicoas_own_copy_shows_its_version_and_no_update(tmp_path: Path) -> None:
    h = _Harness(_cli(tmp_path / "claude", "2.1.330 (Claude Code)"), "2.1.357")
    h.ours = True
    assert h.updates.status("claude") == {"version": "2.1.330"}
    assert h.fetched == []
    assert "error" in h.updates.start("claude")


def test_version_and_release_are_remembered(tmp_path: Path) -> None:
    binary = _cli(tmp_path / "codex", "codex-cli 0.176.0")
    h = _Harness(binary, "0.180.0")
    h.updates.status("codex")
    h.updates.status("codex")
    assert (tmp_path / "asked").read_text().count("asked") == 1
    assert len(h.fetched) == 1

    _cli(binary, "codex-cli 0.177.0", update="exit 0 # replaced")
    assert h.updates.status("codex")["version"] == "0.177.0"
    h.now += au.RELEASE_KEPT_SECONDS + 1
    h.updates.status("codex")
    assert len(h.fetched) == 2


def test_an_unreachable_release_feed_is_asked_again_sooner(tmp_path: Path) -> None:
    h = _Harness(_cli(tmp_path / "codex", "0.176.0"), None)
    h.updates.status("codex")
    h.now += au.RELEASE_RETRY_SECONDS + 1
    h.release = "0.180.0"
    assert h.updates.status("codex")["latest"] == "0.180.0"


def test_homebrew_installs_follow_the_cask(tmp_path: Path) -> None:
    cask = tmp_path / "Caskroom" / "codex" / "0.176.0" / "codex"
    _cli(cask, "0.176.0")
    link = tmp_path / "bin" / "codex"
    link.parent.mkdir()
    link.symlink_to(cask)
    assert (
        release_url("codex", str(link))
        == "https://formulae.brew.sh/api/cask/codex.json"
    )
    # Homebrew's OpenCode is OpenCode 2, which Vicoa doesn't drive.
    formula = tmp_path / "Cellar" / "opencode" / "2.5.1" / "bin" / "opencode"
    assert release_url("opencode", str(_cli(formula, "2.5.1"))) is None


def test_claude_follows_its_stable_channel(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    assert au.release_channel("claude") == "latest"
    (tmp_path / ".claude").mkdir()
    settings = tmp_path / ".claude" / "settings.json"
    settings.write_text('{"autoUpdatesChannel": "stable"}')
    assert au.release_channel("claude") == "stable"
    assert au.release_channel("codex") == "latest"
    settings.write_text("{ not json")
    assert au.release_channel("claude") == "latest"


def test_update_runs_the_clis_own_updater(tmp_path: Path) -> None:
    script = (
        'echo "args $*"; printf "\\033[32mupdated\\033[0m\\n" >&2; '
        'echo "codex-cli 0.180.0" >"$here/version"; echo "# new" >>"$0"'
    )
    h = _Harness(_cli(tmp_path / "codex", "0.176.0", update=script), "0.180.0")
    started = h.updates.start("codex")
    assert started["update"]["phase"] == "running"
    status = h.finished("codex")
    assert status == {
        "version": "0.180.0",
        "update": {"phase": "done", "output": "args update\nupdated"},
    }


def test_a_running_update_is_joined_and_leaves_the_cli_alone(tmp_path: Path) -> None:
    wait = 'while [ ! -e "$here/go" ]; do sleep 0.02; done; echo ran >>"$here/runs"'
    h = _Harness(_cli(tmp_path / "codex", "0.176.0", update=wait), "0.180.0")
    h.updates.start("codex")
    asked = (tmp_path / "asked").read_text()
    assert h.updates.start("codex")["update"]["phase"] == "running"
    assert h.updates.status("codex")["version"] == "0.176.0"
    assert (tmp_path / "asked").read_text() == asked
    (tmp_path / "go").touch()
    h.finished("codex")
    assert (tmp_path / "runs").read_text() == "ran\n"


def test_a_failed_update_says_why(tmp_path: Path) -> None:
    script = 'echo "EACCES: permission denied" >&2; exit 243'
    h = _Harness(_cli(tmp_path / "codex", "0.176.0", update=script), "0.180.0")
    h.updates.start("codex")
    status = h.finished("codex")
    assert status["latest"] == "0.180.0"
    assert status["update"] == {
        "phase": "failed",
        "output": "EACCES: permission denied",
        "error": "The updater stopped with exit code 243.",
    }


def test_a_finished_update_stops_being_news(tmp_path: Path) -> None:
    h = _Harness(_cli(tmp_path / "codex", "0.176.0"), "0.176.0")
    h.updates.start("codex")
    assert h.finished("codex")["update"]["phase"] == "done"
    h.now += au.UPDATE_KEPT_SECONDS + 1
    assert h.updates.status("codex") == {"version": "0.176.0"}


def test_a_stuck_update_is_stopped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(au, "UPDATE_TIMEOUT_SECONDS", 0.2)
    h = _Harness(_cli(tmp_path / "codex", "0.176.0", update="sleep 60"), "0.180.0")
    h.updates.start("codex")
    status = h.finished("codex")
    assert status["update"]["error"] == "The updater took too long and was stopped."


def test_the_clis_own_folder_leads_its_path(tmp_path: Path) -> None:
    script = 'echo "$PATH"'
    h = _Harness(_cli(tmp_path / "codex", "0.176.0", update=script), "0.180.0")
    h.updates.start("codex")
    output = h.finished("codex")["update"]["output"]
    assert output.split(os.pathsep)[0] == str(tmp_path)
