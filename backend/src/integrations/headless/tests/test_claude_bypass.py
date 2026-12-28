from __future__ import annotations

import json
import os
import subprocess
import uuid
from unittest.mock import AsyncMock

import pytest

from _fakes import FakeAsyncVicoaClient
from integrations.headless import claude_bypass
from integrations.headless.claude_bypass import (
    ALLOW_FLAG,
    NEEDS_NEWER_CLAUDE,
    REFUSED_AS_ROOT,
    TURNED_OFF,
    bypass_blocker,
)

NOT_LAUNCHED_WITH_IT = (
    "Cannot set permission mode to bypassPermissions because the session was "
    "not launched with --dangerously-skip-permissions"
)
DISABLED = (
    "Cannot set permission mode to bypassPermissions because it is disabled by "
    "settings or configuration"
)


@pytest.fixture
def claude_prints(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(claude_bypass, "_is_root", lambda: False)

    def _prints(output: str) -> None:
        def run(command: list[str], **_: object) -> subprocess.CompletedProcess[str]:
            assert command == ["/opt/claude", "--version"]
            return subprocess.CompletedProcess(command, 0, stdout=output, stderr="")

        monkeypatch.setattr(claude_bypass.subprocess, "run", run)

    return _prints


@pytest.mark.parametrize(
    ("output", "blocker"),
    [
        ("2.1.358 (Claude Code)", None),
        ("2.1.283 (Claude Code)", None),
        ("2.2.0 (Claude Code)", None),
        ("2.1.258 (Claude Code)", NEEDS_NEWER_CLAUDE),
        ("2.0.300 (Claude Code)", NEEDS_NEWER_CLAUDE),
        ("no version here", NEEDS_NEWER_CLAUDE),
    ],
)
def test_older_builds_are_not_given_the_flag(claude_prints, output, blocker) -> None:
    claude_prints(output)
    assert bypass_blocker("/opt/claude") == blocker


def test_a_cli_that_does_not_run_is_not_given_the_flag(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(claude_bypass, "_is_root", lambda: False)
    assert bypass_blocker(str(tmp_path / "gone")) == NEEDS_NEWER_CLAUDE


def test_root_gets_the_flag_only_in_a_sandbox(claude_prints, monkeypatch) -> None:
    claude_prints("2.1.358 (Claude Code)")
    monkeypatch.setattr(claude_bypass, "_is_root", lambda: True)
    monkeypatch.delenv("IS_SANDBOX", raising=False)
    assert bypass_blocker("/opt/claude") == REFUSED_AS_ROOT
    monkeypatch.setenv("IS_SANDBOX", "1")
    assert bypass_blocker("/opt/claude") is None


def _runner(make_runner, mode: str | None = "default"):
    runner = make_runner(vicoa_client=FakeAsyncVicoaClient())
    runner.session_id = str(uuid.uuid4())
    runner.permission_mode = mode
    runner.thinking_effort = None
    runner.system_prompt = None
    runner.allowed_tools = None
    runner.disallowed_tools = None
    runner.cwd = os.getcwd()
    runner.extra_args = {"betas": "x"}
    runner.is_resuming = False
    runner._initial_connect_done = False
    return runner


@pytest.mark.parametrize("mode", [None, "default", "plan", "bypassPermissions"])
@pytest.mark.parametrize("state", ["new", "resumed", "reconnected"])
def test_every_launch_allows_the_switch_and_keeps_its_mode(
    make_runner, mode, state
) -> None:
    runner = _runner(make_runner, mode)
    runner.is_resuming = state == "resumed"
    runner._initial_connect_done = state == "reconnected"

    options = runner._build_claude_options()

    assert options.extra_args == {"betas": "x", ALLOW_FLAG: None}
    assert options.permission_mode == mode
    assert runner.extra_args == {"betas": "x"}


def test_a_blocked_launch_goes_without_the_flag(make_runner) -> None:
    runner = _runner(make_runner)
    runner._bypass_blocker = NEEDS_NEWER_CLAUDE
    assert runner._build_claude_options().extra_args == {"betas": "x"}


@pytest.mark.parametrize(
    ("blocker", "error", "reason"),
    [
        (NEEDS_NEWER_CLAUDE, NOT_LAUNCHED_WITH_IT, NEEDS_NEWER_CLAUDE),
        (REFUSED_AS_ROOT, NOT_LAUNCHED_WITH_IT, REFUSED_AS_ROOT),
        (None, DISABLED, TURNED_OFF),
        (NEEDS_NEWER_CLAUDE, DISABLED, TURNED_OFF),
        (None, "Something else", "Something else"),
    ],
)
@pytest.mark.asyncio
async def test_a_refusal_says_why_and_changes_nothing(
    make_runner, blocker, error, reason
) -> None:
    runner = _runner(make_runner)
    runner._bypass_blocker = blocker
    runner.claude_client = AsyncMock()
    runner.claude_client.set_permission_mode = AsyncMock(side_effect=Exception(error))
    runner._send_feedback_message = AsyncMock()
    runner._mark_awaiting_input_after_settings_change = AsyncMock()

    await _switch(runner)

    runner._send_feedback_message.assert_awaited_once_with(
        f"Failed to change permission mode: {reason}"
    )
    assert runner.permission_mode == "default"
    assert runner.vicoa_client.patch_calls == []
    runner._mark_awaiting_input_after_settings_change.assert_awaited_once()


@pytest.mark.asyncio
async def test_a_refusal_during_a_turn_leaves_the_session_working(make_runner) -> None:
    runner = _runner(make_runner)
    runner._open_turns.append("foreground")
    runner.claude_client = AsyncMock()
    runner.claude_client.set_permission_mode = AsyncMock(
        side_effect=Exception(DISABLED)
    )
    runner._mark_awaiting_input_after_settings_change = AsyncMock()

    await _switch(runner)

    runner._mark_awaiting_input_after_settings_change.assert_not_awaited()


async def _switch(runner) -> None:
    await runner._handle_control_command(
        json.dumps(
            {
                "type": "control",
                "setting": "permission_mode",
                "value": "bypassPermissions",
            }
        )
    )
