"""The once-a-day check for a newer vicoa."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
import requests

from vicoa import updates
from vicoa.installation import Installation, InstallMethod


class Registry:
    def __init__(self) -> None:
        self.asked: list[str] = []
        self.npm = "1.10.16"
        self.pypi = "1.10.13"
        self.online = True

    def get(self, url: str, timeout: float) -> SimpleNamespace:
        host = url.split("/")[2]
        self.asked.append(host)
        if not self.online:
            raise requests.ConnectionError("offline")
        body = {
            "registry.npmjs.org": {"version": self.npm},
            "pypi.org": {"info": {"version": self.pypi}},
        }[host]
        return SimpleNamespace(json=lambda: body, raise_for_status=lambda: None)


@pytest.fixture
def registry(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Registry:
    fake = Registry()
    monkeypatch.setattr(updates.requests, "get", fake.get)
    monkeypatch.setattr(updates, "STATE_PATH", tmp_path / ".vicoa/update_check.json")
    _installed_with(monkeypatch, "script")
    return fake


def _installed_with(monkeypatch: pytest.MonkeyPatch, method: InstallMethod) -> None:
    monkeypatch.setattr(
        updates, "current_installation", lambda: Installation(method, Path("/x/vicoa"))
    )


def test_finds_a_newer_version_and_asks_the_registry_once_a_day(
    registry: Registry, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = 1_000_000.0
    monkeypatch.setattr(updates.time, "time", lambda: now)

    for _ in range(2):
        update = updates.available_update("1.10.0")
        assert update is not None and update.latest == "1.10.16"
    assert registry.asked == ["registry.npmjs.org"]

    now += updates.CHECK_INTERVAL_SECONDS
    registry.npm = "1.10.17"
    update = updates.available_update("1.10.0")
    assert update is not None and update.latest == "1.10.17"


def test_a_clock_set_back_does_not_stop_the_checks(
    registry: Registry, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = 1_000_000.0
    monkeypatch.setattr(updates.time, "time", lambda: now)
    updates.available_update("1.10.0")
    now -= 500_000

    updates.available_update("1.10.0")

    assert len(registry.asked) == 2


@pytest.mark.parametrize("current", ["1.10.16", "1.11.0", "unknown"])
def test_nothing_to_offer(registry: Registry, current: str) -> None:
    assert updates.available_update(current) is None


def test_python_install_is_compared_with_pypi(
    registry: Registry, monkeypatch: pytest.MonkeyPatch
) -> None:
    _installed_with(monkeypatch, "uv")

    update = updates.available_update("1.10.0")

    assert update is not None and update.latest == "1.10.13"
    assert updates.available_update("1.10.13") is None


@pytest.mark.parametrize("method", ["desktop", "source"])
def test_an_install_that_is_not_upgraded_by_hand_is_not_checked(
    registry: Registry, monkeypatch: pytest.MonkeyPatch, method: InstallMethod
) -> None:
    _installed_with(monkeypatch, method)

    assert updates.available_update("1.10.0") is None
    assert registry.asked == []


def test_a_skipped_version_stays_quiet_until_the_next_one(registry: Registry) -> None:
    updates.skip_version("1.10.16")
    assert updates.available_update("1.10.0") is None

    updates.STATE_PATH.write_text('{"skipped": "1.10.16"}')
    registry.npm = "1.10.17"
    assert updates.available_update("1.10.0") is not None


def test_offline_or_a_broken_cache_never_raises(registry: Registry) -> None:
    updates.STATE_PATH.parent.mkdir()
    updates.STATE_PATH.write_text("not json")
    assert updates.available_update("1.10.0") is not None

    updates.STATE_PATH.write_text('{"npm": {"checked_at": "soon", "latest": 3}}')
    assert updates.available_update("1.10.0") is not None

    updates.STATE_PATH.unlink()
    registry.online = False
    assert updates.available_update("1.10.0") is None


@pytest.mark.parametrize(
    "method, command",
    [("script", "vicoa upgrade"), ("npx", "npx @vicoa/cli@latest")],
)
def test_notice_goes_to_stderr(
    capsys: pytest.CaptureFixture[str], method: InstallMethod, command: str
) -> None:
    updates.print_notice(
        updates.Update(Installation(method, Path("/x/vicoa")), "1.10.0", "1.10.16")
    )

    captured = capsys.readouterr()
    assert captured.out == ""
    assert "1.10.0 → 1.10.16" in captured.err
    assert f"Run: {command}\n" in captured.err
