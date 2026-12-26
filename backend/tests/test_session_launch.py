"""Headless session launch: one Popen for both spawn paths, Windows-safe.

Covers MachineDaemon._launch_session_process (shared by the app's
``spawn-session`` RPC and the queued spawn requests ``vicoa session start``
files), the Windows creation flags it passes, and how a Windows startup
failure (0xC0000142, reported by Popen as 3221225794) reads in the error each
path surfaces.
"""

from __future__ import annotations

import ctypes
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from vicoa import machine_daemon
from vicoa.machine_daemon import MachineDaemon, _describe_exit_code


@pytest.fixture(autouse=True)
def _home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(Path, "home", staticmethod(lambda: tmp_path))
    return tmp_path


@pytest.fixture
def daemon(monkeypatch: pytest.MonkeyPatch) -> MachineDaemon:
    daemon = MachineDaemon(api_key="test-key", base_url="http://localhost:0")
    monkeypatch.setattr(daemon, "send_heartbeat", lambda: None)
    monkeypatch.setattr(daemon, "_check_agent_installation", lambda agent: None)
    monkeypatch.setattr(daemon, "_build_headless_command", lambda **kw: ["agent"])
    return daemon


class _FakeProcess:
    pid = 4321

    def __init__(self, exit_code: int | None = None) -> None:
        self._exit_code = exit_code

    def poll(self) -> int | None:
        return self._exit_code

    def terminate(self) -> None:
        self._exit_code = -15


def _capture_popen(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    captured: dict[str, Any] = {}

    def fake_popen(command: list[str], **kw: Any) -> _FakeProcess:
        captured["command"] = command
        captured.update(kw)
        return _FakeProcess()

    monkeypatch.setattr(subprocess, "Popen", fake_popen)
    return captured


# ----- exit code rendering -----


@pytest.mark.parametrize("code", [0, 1, 2, 255, -9, -15])
def test_ordinary_exit_codes_are_left_alone(code: int) -> None:
    assert _describe_exit_code(code) == str(code)


def test_dll_init_failed_is_rendered_in_hex_with_its_name() -> None:
    assert _describe_exit_code(3221225794) == (
        "0xC0000142 (STATUS_DLL_INIT_FAILED: Windows could not initialize the process)"
    )


def test_unknown_windows_status_is_still_hex() -> None:
    assert _describe_exit_code(0xC0000409) == "0xC0000409"


# ----- the shared launch -----


def test_launch_detaches_the_child(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    captured = _capture_popen(monkeypatch)

    daemon._launch_session_process(
        ["agent"], cwd=str(tmp_path), env={"A": "1"}, session_id="s1"
    )

    assert captured["cwd"] == str(tmp_path)
    assert captured["env"] == {"A": "1"}
    assert captured["start_new_session"] is True
    assert captured["creationflags"] == 0
    assert captured["stdin"] is subprocess.DEVNULL
    assert captured["stdout"] is subprocess.DEVNULL
    # stderr is the per-session log, and the daemon's copy is closed after.
    assert captured["stderr"].name == str(daemon._session_stderr_path("s1"))
    assert captured["stderr"].closed


@pytest.mark.parametrize(
    ("daemon_has_console", "expected_flags"),
    [
        # CLI-started daemon (DETACHED_PROCESS): each session gets a console of
        # its own, and without CREATE_NO_WINDOW that console gets a window,
        # which is where 0xC0000142 comes from.
        (False, 0x08000000),
        # Desktop-app daemon: sessions share its console, as they always did.
        (True, 0),
    ],
)
def test_launch_on_windows_hides_the_console_only_for_a_consoleless_daemon(
    daemon: MachineDaemon,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    daemon_has_console: bool,
    expected_flags: int,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(subprocess, "CREATE_NO_WINDOW", 0x08000000, raising=False)
    monkeypatch.setattr(
        machine_daemon, "_attached_to_console", lambda: daemon_has_console
    )
    captured = _capture_popen(monkeypatch)

    daemon._launch_session_process(
        ["agent"], cwd=str(tmp_path), env={}, session_id="s1"
    )

    # Never CREATE_NEW_PROCESS_GROUP: it would disable Ctrl+C for the whole
    # session tree.
    assert captured["creationflags"] == expected_flags


def _fake_windll(get_console_process_list: Any) -> SimpleNamespace:
    return SimpleNamespace(
        kernel32=SimpleNamespace(GetConsoleProcessList=get_console_process_list)
    )


def _raise(*_: Any) -> int:
    raise OSError("probe failed")


@pytest.mark.parametrize(
    ("get_console_process_list", "expected"),
    [
        (lambda buf, size: 2, True),  # attached, alongside one other process
        (lambda buf, size: 0, False),  # no console: the call fails with 0
        (_raise, False),  # a broken probe falls back to hiding the window
    ],
)
def test_console_probe(
    monkeypatch: pytest.MonkeyPatch, get_console_process_list: Any, expected: bool
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(
        ctypes, "windll", _fake_windll(get_console_process_list), raising=False
    )
    assert machine_daemon._attached_to_console() is expected


def test_console_probe_is_windows_only(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "darwin")
    assert machine_daemon._attached_to_console() is False


# ----- both spawn paths go through it -----


def _stub_launch(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, process: _FakeProcess
) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []

    def fake_launch(command: list[str], **kw: Any) -> _FakeProcess:
        calls.append({"command": command, **kw})
        return process

    monkeypatch.setattr(daemon, "_launch_session_process", fake_launch)
    return calls


def test_queued_spawn_request_reports_windows_failure_readably(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _stub_launch(daemon, monkeypatch, _FakeProcess(exit_code=3221225794))
    reports: list[tuple[str, dict[str, Any]]] = []
    monkeypatch.setattr(
        daemon,
        "report_request_status",
        lambda request_id, status, **kw: reports.append((status, kw)) or True,
    )

    daemon.process_request(
        {
            "request_id": "r1",
            "directory": str(tmp_path),
            "agent": "codex",
            "agent_instance_id": "s1",
        }
    )

    assert calls and calls[0]["session_id"] == "s1"
    assert calls[0]["cwd"] == str(tmp_path)
    assert reports == [
        (
            "error",
            {
                "message": "Headless process exited with code 0xC0000142 "
                "(STATUS_DLL_INIT_FAILED: Windows could not initialize the process)"
            },
        )
    ]


def test_spawn_session_rpc_uses_the_shared_launch(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _stub_launch(daemon, monkeypatch, _FakeProcess())
    monkeypatch.setattr(daemon, "_monitor_session_process", lambda **kw: None)
    monkeypatch.setattr(
        daemon, "_wait_for_registration", lambda session_id, process, **kw: None
    )

    result = daemon.spawn_session_rpc(
        {"params": {"directory": str(tmp_path), "agent": "codex"}}
    )

    assert "error" not in result
    assert calls and calls[0]["session_id"] == result["agent_instance_id"]
    assert calls[0]["cwd"] == str(tmp_path)


def test_rpc_wait_surfaces_the_windows_status_instead_of_try_again(
    daemon: MachineDaemon,
) -> None:
    # The child died before running a line, so its stderr log is empty.
    failure = daemon._wait_for_registration(
        "s1",
        _FakeProcess(exit_code=3221225794),  # type: ignore[arg-type]
        timeout=2.0,
    )
    assert failure is not None
    assert failure.code == "exited_early"
    # The raw status travels with it, so telemetry can count it per code.
    assert failure.exit_code == 3221225794
    assert failure.message == (
        "Couldn't start the session: the agent exited with 0xC0000142 "
        "(STATUS_DLL_INIT_FAILED: Windows could not initialize the process)"
    )


# ----- the spawn-time heartbeat is off the launch path -----


def test_spawn_does_not_wait_for_the_machine_heartbeat(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """It was a blocking server round trip in front of every launch."""
    import threading

    release = threading.Event()
    beats: list[str] = []

    def slow_heartbeat() -> None:
        release.wait(5)
        beats.append("sent")

    monkeypatch.setattr(daemon, "send_heartbeat", slow_heartbeat)
    calls = _stub_launch(daemon, monkeypatch, _FakeProcess())
    monkeypatch.setattr(daemon, "_monitor_session_process", lambda **kw: None)
    monkeypatch.setattr(
        daemon, "_wait_for_registration", lambda session_id, process, **kw: None
    )

    result = daemon.spawn_session_rpc(
        {"params": {"directory": str(tmp_path), "agent": "codex"}}
    )

    assert "error" not in result
    assert calls  # launched while the heartbeat is still in flight
    assert beats == []
    release.set()


def test_spawn_with_a_known_dead_credential_fails_before_launching(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _stub_launch(daemon, monkeypatch, _FakeProcess())
    daemon._fatal_auth.set()

    result = daemon.spawn_session_rpc(
        {"params": {"directory": str(tmp_path), "agent": "codex"}}
    )

    assert "401" in result.get("error", "")
    assert result["error_code"] == "auth"
    assert calls == []


# ----- every spawn failure carries a stable cause -----


def test_a_missing_agent_cli_is_not_installed(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _stub_launch(daemon, monkeypatch, _FakeProcess())
    monkeypatch.setattr(
        daemon, "_check_agent_installation", lambda agent: "Codex CLI is missing."
    )

    result = daemon.spawn_session_rpc(
        {"params": {"directory": str(tmp_path), "agent": "codex"}}
    )

    assert result == {"error": "Codex CLI is missing.", "error_code": "not_installed"}
    assert calls == []


def test_a_missing_agent_the_row_still_offers_is_republished_once(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # The CLI was removed after registration: the pickers still offer it, so
    # the first spawn that runs into it refreshes the row, and only that one.
    _stub_launch(daemon, monkeypatch, _FakeProcess())
    monkeypatch.setattr(
        daemon, "_check_agent_installation", lambda agent: "Codex CLI is missing."
    )
    published: list[str] = []
    monkeypatch.setattr(
        daemon, "_publish_available_agents", lambda: published.append("publish")
    )
    monkeypatch.setattr(
        machine_daemon,
        "Thread",
        lambda target, **kw: SimpleNamespace(start=target),
    )
    daemon._published_agents = {"claude": True, "codex": True}

    for _ in range(2):
        daemon.spawn_session_rpc(
            {"params": {"directory": str(tmp_path), "agent": "codex"}}
        )

    assert published == ["publish"]


def test_a_malformed_request_is_invalid_request(daemon: MachineDaemon) -> None:
    result = daemon.spawn_session_rpc({"params": {"directory": " ", "agent": "codex"}})

    assert result == {
        "error": "Invalid directory supplied",
        "error_code": "invalid_request",
    }


def test_a_folder_that_cannot_be_created_is_directory_failed(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    import errno

    calls = _stub_launch(daemon, monkeypatch, _FakeProcess())

    def read_only(path: str, exist_ok: bool = False) -> None:
        raise OSError(errno.EROFS, "Read-only file system", path)

    monkeypatch.setattr(machine_daemon.os, "makedirs", read_only)

    result = daemon.spawn_session_rpc(
        {"params": {"directory": str(tmp_path / "gone"), "agent": "codex"}}
    )

    assert result["error_code"] == "directory_failed"
    assert result["os_error"] == errno.EROFS
    # The message the user sees is unchanged.
    assert result["error"].startswith(
        "Failed to launch headless session: [Errno 30] Read-only file system"
    )
    assert calls == []


def test_a_launch_failure_reports_the_windows_error_number(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    class _WindowsError(OSError):
        # What Popen raises on Windows when the command line is too long.
        winerror = 206

    def fail(command: list[str], **kw: Any) -> _FakeProcess:
        raise _WindowsError(2, "The filename or extension is too long")

    monkeypatch.setattr(daemon, "_launch_session_process", fail)

    result = daemon.spawn_session_rpc(
        {"params": {"directory": str(tmp_path), "agent": "codex"}}
    )

    assert result["error_code"] == "launch_failed"
    # winerror beats the errno Windows maps it onto.
    assert result["os_error"] == 206
    assert result["error"].startswith("Failed to launch headless session:")


def test_a_child_that_dies_before_registering_is_exited_early(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _stub_launch(daemon, monkeypatch, _FakeProcess(exit_code=3221225794))
    monkeypatch.setattr(daemon, "_monitor_session_process", lambda **kw: None)

    result = daemon.spawn_session_rpc(
        {"params": {"directory": str(tmp_path), "agent": "codex"}}
    )

    assert result["error_code"] == "exited_early"
    assert result["exit_code"] == 3221225794
    assert "0xC0000142" in result["error"]
    assert "agent_instance_id" not in result


def test_both_spawn_paths_give_the_session_the_same_environment(
    daemon: MachineDaemon, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls = _stub_launch(daemon, monkeypatch, _FakeProcess())
    monkeypatch.setattr(daemon, "_monitor_session_process", lambda **kw: None)
    monkeypatch.setattr(
        daemon, "_wait_for_registration", lambda session_id, process, **kw: None
    )
    monkeypatch.setattr(daemon, "_wait_for_process_ready", lambda process: True)
    monkeypatch.setattr(daemon, "report_request_status", lambda *a, **kw: True)

    daemon.spawn_session_rpc({"params": {"directory": str(tmp_path), "agent": "codex"}})
    daemon.process_request(
        {"request_id": "r1", "directory": str(tmp_path), "agent": "codex"}
    )

    from_app, queued = (call["env"] for call in calls)
    assert from_app.pop("VICOA_AGENT_INSTANCE_ID") == calls[0]["session_id"]
    assert queued.pop("VICOA_AGENT_INSTANCE_ID") == calls[1]["session_id"]
    assert from_app == queued
    assert queued["VICOA_API_KEY"] == daemon.api_key
    assert queued["VICOA_API_URL"] == daemon.base_url
