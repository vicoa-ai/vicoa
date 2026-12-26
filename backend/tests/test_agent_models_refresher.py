"""The daemon's probe-on-change loop: when a CLI runs, and what it publishes."""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any, Mapping, Optional

import pytest

from vicoa.rpc import agent_models as am
from vicoa.rpc.agent_models import (
    FAILURE_BACKOFF_SECONDS,
    AgentChoices,
    AgentModelsRefresher,
    fingerprint,
    rpc_agents_param,
)

_MODELS = [
    {"id": "gpt-6-luna", "label": "GPT-6 Luna", "efforts": ["low", "high"]},
    {"id": "gpt-5.6-terra", "label": "Terra", "hidden": True, "more": True},
    {"id": "gpt-reserve", "label": "Reserve", "hidden": True},
]


class _Harness:
    def __init__(self, tmp_path: Path, binary: Optional[Path]) -> None:
        self.binary = binary
        self.calls: list[tuple[str, str, Mapping[str, str], str]] = []
        self.published: list[tuple[str, AgentChoices, dict[str, Any]]] = []
        self.answer: Any = _MODELS
        self.modes: list[dict[str, Any]] = []
        self.now = 1000.0
        self.refresher = AgentModelsRefresher(
            binary_for=lambda agent: str(self.binary) if self.binary else None,
            env_for=lambda agent, binary: {"USER": "tester"},
            publish=lambda agent, choices, probe: self.published.append(
                (agent, choices, probe)
            ),
            lister=self._list,
            clock=lambda: self.now,
            probe_dir=tmp_path / "probe",
        )

    def _list(
        self, agent: str, binary: str, env: Mapping[str, str], cwd: str
    ) -> AgentChoices:
        self.calls.append((agent, binary, env, cwd))
        if isinstance(self.answer, Exception):
            raise self.answer
        return AgentChoices(self.answer, self.modes)


@pytest.fixture
def binary(tmp_path: Path) -> Path:
    path = tmp_path / "codex"
    path.write_text("v1")
    return path


def _touch_new_version(path: Path) -> None:
    path.write_text(path.read_text() + "-next")
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))


def test_first_refresh_probes_publishes_and_returns(
    tmp_path: Path, binary: Path
) -> None:
    h = _Harness(tmp_path, binary)
    result = h.refresher.refresh("codex")
    assert result["installed"] is True and result["probed"] is True
    assert [m["id"] for m in result["models"]] == [m["id"] for m in _MODELS]
    agent, binary_used, env, cwd = h.calls[0]
    assert (agent, binary_used, env) == ("codex", str(binary), {"USER": "tester"})
    assert Path(cwd) == tmp_path / "probe" and Path(cwd).is_dir()
    (published,) = h.published
    assert published[0] == "codex"
    assert published[2]["source"] == "probe"
    assert published[2]["fingerprint"] == fingerprint("codex", str(binary))


def test_unchanged_cli_is_not_run_again(tmp_path: Path, binary: Path) -> None:
    h = _Harness(tmp_path, binary)
    h.refresher.refresh("codex")
    again = h.refresher.refresh("codex")
    assert again["probed"] is False
    assert again["models"][0]["id"] == "gpt-6-luna"
    assert len(h.calls) == 1 and len(h.published) == 1


def test_permission_modes_go_with_the_models(tmp_path: Path, binary: Path) -> None:
    h = _Harness(tmp_path, binary)
    assert "modes" not in h.refresher.refresh("codex")
    h.modes = [
        {"id": "default", "label": "Ask for approval", "is_default": True},
        {"id": "auto", "label": "Approve for me"},
    ]
    assert h.refresher.refresh("codex", force=True)["modes"] == h.modes
    assert h.published[-1][1].modes == h.modes
    assert h.refresher.refresh("codex")["modes"] == h.modes


def test_an_upgraded_cli_is_probed_again(tmp_path: Path, binary: Path) -> None:
    h = _Harness(tmp_path, binary)
    h.refresher.refresh("codex")
    _touch_new_version(binary)
    assert h.refresher.refresh("codex")["probed"] is True
    assert len(h.calls) == 2


def test_force_probes_even_when_unchanged(tmp_path: Path, binary: Path) -> None:
    h = _Harness(tmp_path, binary)
    h.refresher.refresh("codex")
    assert h.refresher.refresh("codex", force=True)["probed"] is True
    assert len(h.calls) == 2


def test_failure_is_not_retried_until_the_backoff_passes(
    tmp_path: Path, binary: Path
) -> None:
    h = _Harness(tmp_path, binary)
    h.answer = RuntimeError("not signed in")
    first = h.refresher.refresh("codex")
    assert first["probed"] is True and first["error"] == "not signed in"
    assert "models" not in first
    second = h.refresher.refresh("codex")
    assert second["probed"] is False and second["error"] == "not signed in"
    assert len(h.calls) == 1
    h.now += FAILURE_BACKOFF_SECONDS + 1
    h.answer = _MODELS
    assert h.refresher.refresh("codex")["probed"] is True
    assert len(h.calls) == 2
    assert not h.published[0][2].get("error")


def test_failure_after_success_keeps_the_known_list(
    tmp_path: Path, binary: Path
) -> None:
    h = _Harness(tmp_path, binary)
    h.refresher.refresh("codex")
    _touch_new_version(binary)
    h.answer = RuntimeError("broken install")
    result = h.refresher.refresh("codex")
    assert result["error"] == "broken install"
    assert result["models"][0]["id"] == "gpt-6-luna"
    assert len(h.published) == 1  # nothing new to publish


def test_an_empty_listing_is_a_failure_not_a_wipe(tmp_path: Path, binary: Path) -> None:
    h = _Harness(tmp_path, binary)
    h.answer = []
    result = h.refresher.refresh("codex")
    assert "error" in result
    assert h.published == []


def test_a_change_after_a_failure_is_retried_at_once(
    tmp_path: Path, binary: Path
) -> None:
    """Signing in rewrites the CLI's auth file, which changes the fingerprint."""
    h = _Harness(tmp_path, binary)
    h.answer = RuntimeError("not signed in")
    h.refresher.refresh("codex")
    _touch_new_version(binary)
    h.answer = _MODELS
    assert h.refresher.refresh("codex")["probed"] is True


def test_not_installed_and_not_listable(tmp_path: Path) -> None:
    h = _Harness(tmp_path, None)
    assert h.refresher.refresh("codex") == {"agent": "codex", "installed": False}
    assert "error" in h.refresher.refresh("gemini")
    assert h.calls == []


def test_publish_failure_still_returns_the_list(tmp_path: Path, binary: Path) -> None:
    h = _Harness(tmp_path, binary)

    def broken_publish(*_args: object) -> None:
        raise ConnectionError("server down")

    h.refresher._publish = broken_publish
    assert h.refresher.refresh("codex")["models"]


def test_refresh_many_serves_hidden_but_never_excluded(
    tmp_path: Path, binary: Path
) -> None:
    h = _Harness(tmp_path, binary)
    result = h.refresher.refresh_many(["codex"])
    assert [m["id"] for m in result["codex"]["models"]] == [
        "gpt-6-luna",
        "gpt-5.6-terra",
    ]
    assert [m["id"] for m in h.published[0][1].models] == [m["id"] for m in _MODELS]


def test_concurrent_callers_share_one_probe(tmp_path: Path, binary: Path) -> None:
    h = _Harness(tmp_path, binary)
    gate = threading.Event()
    entered = threading.Event()
    original = h._list

    def slow_list(*args: Any) -> AgentChoices:
        entered.set()
        gate.wait(5)
        return original(*args)

    h.refresher._lister = slow_list
    results: list[dict[str, Any]] = []
    first = threading.Thread(
        target=lambda: results.append(h.refresher.refresh("codex"))
    )
    first.start()
    assert entered.wait(5)
    second = threading.Thread(
        target=lambda: results.append(h.refresher.refresh("codex"))
    )
    second.start()
    gate.set()
    first.join(5)
    second.join(5)
    assert len(h.calls) == 1
    assert sorted(r["probed"] for r in results) == [False, True]


def test_fingerprint_tracks_the_agents_config_files(tmp_path: Path) -> None:
    binary = tmp_path / "codex"
    binary.write_text("x")
    before = fingerprint("codex", str(binary), home=tmp_path)
    auth = tmp_path / ".codex" / "auth.json"
    auth.parent.mkdir()
    auth.write_text("{}")
    after = fingerprint("codex", str(binary), home=tmp_path)
    assert before != after
    assert after == fingerprint("codex", str(binary), home=tmp_path)
    (tmp_path / ".claude").mkdir()
    (tmp_path / ".claude" / "settings.json").write_text("{}")
    assert after == fingerprint("codex", str(binary), home=tmp_path)


def test_rpc_agents_param() -> None:
    assert rpc_agents_param({}) == list(am.PROBED_AGENTS)
    assert rpc_agents_param({"agent": "Codex"}) == ["codex"]
    assert rpc_agents_param({"agents": ["claude", " claude ", "", 3, "pi"]}) == [
        "claude",
        "pi",
    ]
    assert rpc_agents_param({"agents": "codex"}) == list(am.PROBED_AGENTS)


@pytest.mark.parametrize("managed", [True, False])
def test_only_vicoas_opencode_refreshes_its_list_before_it_is_read(
    monkeypatch: pytest.MonkeyPatch, managed: bool
) -> None:
    from integrations.headless import model_discovery as md

    ran: list[str] = []

    def failing_refresh(binary: str, **_: Any) -> bool:
        ran.append("refresh")
        return False

    def listing(binary: str, **_: Any) -> str:
        ran.append("list")
        return "opencode/big-pickle\n"

    monkeypatch.setattr(am, "is_managed_path", lambda path: managed)
    monkeypatch.setattr(md, "refresh_opencode_models", failing_refresh)
    monkeypatch.setattr(md, "probe_opencode", listing)

    assert am.list_models("opencode", "/x/opencode", {}, "/tmp") == [
        {"id": "opencode/big-pickle", "label": "opencode/big-pickle"}
    ]
    assert ran == (["refresh", "list"] if managed else ["list"])
