"""`vicoa headless` start-up: nothing that only feeds the dashboard holds up the
agent.

The daemon launches every app-started session as `vicoa headless`. Two things
used to run, blocking, before the agent's own code: the npm update check (a
banner nobody reads for a background session) and the slash-command upload
(the server's fallback copy of the command index, whose client retries for up
to 30s per attempt when the server is slow).
"""

from __future__ import annotations

import importlib
import io
import sys
import types
from argparse import Namespace
from typing import Any

import pytest

from vicoa import cli


def test_the_help_lists_every_command_but_headless(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(sys, "argv", ["vicoa", "--help"])

    with pytest.raises(SystemExit):
        cli.main()

    help_text = capsys.readouterr().out
    assert "headless" not in help_text
    assert "session" in help_text


def test_headless_skips_the_update_check(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(cli, "check_for_updates", lambda: calls.append("update-check"))
    monkeypatch.setattr(
        cli, "offer_update", lambda *_a, **_k: calls.append("update-check")
    )
    monkeypatch.setattr(
        cli, "cmd_headless", lambda args, unknown: calls.append("headless")
    )
    monkeypatch.setattr(sys, "argv", ["vicoa", "headless", "--api-key", "k"])

    cli.main()

    assert calls == ["headless"]


@pytest.mark.parametrize(
    "argv, runs, expected",
    [
        (["daemon"], "cmd_machine_daemon", ["offer daemon=True", "ran"]),
        (["ls"], "cmd_ls", ["notice", "ran"]),
    ],
)
def test_other_commands_still_check_for_updates(
    monkeypatch: pytest.MonkeyPatch, argv: list[str], runs: str, expected: list[str]
) -> None:
    calls: list[str] = []
    monkeypatch.setattr(cli, "check_for_updates", lambda: calls.append("notice"))
    monkeypatch.setattr(
        cli,
        "offer_update",
        lambda current, *, starts_daemon: calls.append(f"offer daemon={starts_daemon}"),
    )
    monkeypatch.setattr(cli, runs, lambda args: calls.append("ran"))
    monkeypatch.setattr(sys, "argv", ["vicoa", *argv])

    cli.main()

    assert calls == expected


def test_sync_user_commands_async_starts_a_daemon_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, object] = {}

    class FakeThread:
        def __init__(self, *, target, args, daemon, name):
            captured.update(target=target, args=args, daemon=daemon, name=name)

        def start(self) -> None:
            captured["started"] = True

    monkeypatch.setattr(cli.threading, "Thread", FakeThread)

    cli.sync_user_commands_async("test-key", "https://api.vicoa.ai", "claude")

    assert captured == {
        "target": cli.sync_user_commands,
        "args": ("test-key", "https://api.vicoa.ai", "claude"),
        "daemon": True,
        "name": "vicoa-command-sync",
        "started": True,
    }


def test_headless_runs_the_agent_without_waiting_for_the_command_upload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[Any] = []

    def blocking_sync(*_args: Any) -> None:
        pytest.fail("the command upload ran on the session's start path")

    monkeypatch.setattr(cli, "ensure_api_key", lambda args: "test-key")
    monkeypatch.setattr(cli, "sync_user_commands", blocking_sync)
    monkeypatch.setattr(
        cli, "sync_user_commands_async", lambda *a: calls.append(("upload", *a))
    )
    monkeypatch.setattr(cli, "sync_project_files_async", lambda *a: None)

    runner = types.ModuleType("fake_headless_runner")
    runner.main = lambda: calls.append("agent")  # type: ignore[attr-defined]
    real_import = importlib.import_module
    monkeypatch.setattr(
        importlib,
        "import_module",
        lambda name, *a: runner
        if name.startswith("integrations.headless")
        else real_import(name, *a),
    )

    cli.cmd_headless(
        Namespace(agent="claude", base_url="https://api.vicoa.ai", session_id="s"),
        [],
    )

    assert calls == [("upload", "test-key", "https://api.vicoa.ai", "claude"), "agent"]


def test_output_to_a_windows_pipe_survives_any_character(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    written = io.BytesIO()
    monkeypatch.setattr(sys, "stdout", io.TextIOWrapper(written, encoding="cp1252"))
    monkeypatch.setattr(cli.os, "name", "nt")
    try:
        cli._allow_any_character_in_output()
    finally:
        # pathlib reads it too, so it can't stay changed for the teardown.
        monkeypatch.setattr(cli.os, "name", "posix")

    print("1.10.0 → 1.10.16", flush=True)

    assert written.getvalue().strip() == b"1.10.0 ? 1.10.16"
