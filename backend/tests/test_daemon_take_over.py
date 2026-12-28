"""``take-over-session``: another agent for a session whose own is still running."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from protocol.agent_switch import TAKE_OVER_METHOD, TAKE_OVER_TOKEN_ENV
from vicoa.machine_daemon import MachineDaemon
from vicoa.session_markers import mark_session_registered

_SESSION = "a0d4ac23-8ec4-47ad-acf7-08c3fc6306a4"


class _Process:
    pid = 4321

    def __init__(self, exit_code: int | None = None) -> None:
        self.exit_code = exit_code

    def poll(self) -> int | None:
        return self.exit_code

    def wait(self) -> int:
        return self.exit_code or 0

    def terminate(self) -> None:
        self.exit_code = -15


@pytest.fixture
def daemon(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> MachineDaemon:
    monkeypatch.setattr(Path, "home", staticmethod(lambda: tmp_path))
    daemon = MachineDaemon(api_key="test-key", base_url="http://localhost:0")
    monkeypatch.setattr(daemon, "_check_agent_installation", lambda agent: None)
    # The session's own agent is there: a plain resume would stop at that.
    monkeypatch.setattr(daemon, "_session_process_is_running", lambda _id: True)
    return daemon


def _call(daemon: MachineDaemon, directory: Path, **resume: Any) -> dict[str, Any]:
    return daemon._handle_rpc_request(
        {
            "method": TAKE_OVER_METHOD,
            "params": {
                "directory": str(directory),
                "agent": "codex",
                "resume": {
                    "agent_instance_id": _SESSION,
                    "take_over": "secret",
                    **resume,
                },
                "metadata": {"model": "gpt-9"},
            },
        }
    )


def test_the_new_agent_gets_the_token_and_its_own_thread(
    daemon: MachineDaemon, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    launched: dict[str, Any] = {}

    def launch(command: list[str], **options: Any) -> _Process:
        launched.update(options, command=command)
        mark_session_registered(_SESSION)
        return _Process()

    monkeypatch.setattr(daemon, "_launch_session_process", launch)

    result = _call(daemon, tmp_path, agent_session_id="thread-1")

    assert result == {"agent_instance_id": _SESSION}
    assert launched["env"][TAKE_OVER_TOKEN_ENV] == "secret"
    command = launched["command"]
    assert command[command.index("--resume") + 1] == _SESSION
    assert command[command.index("--codex-thread-id") + 1] == "thread-1"
    # Anyone can list processes.
    assert "secret" not in command


def test_a_failed_start_gives_the_reason_and_leaves_the_session_alone(
    daemon: MachineDaemon, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    statuses: list[str] = []
    monkeypatch.setattr(
        daemon, "_update_instance_status", lambda _id, status: statuses.append(status)
    )

    def launch(command: list[str], **options: Any) -> _Process:
        path = daemon._session_stderr_path(_SESSION)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("Codex isn't signed in.\n")
        return _Process(exit_code=1)

    monkeypatch.setattr(daemon, "_launch_session_process", launch)

    result = _call(daemon, tmp_path)

    assert result["error"] == "Couldn't start the session: Codex isn't signed in."
    assert statuses == []


def test_a_missing_folder_is_not_made(daemon: MachineDaemon, tmp_path: Path) -> None:
    gone = tmp_path / "gone"

    assert "no longer there" in _call(daemon, gone)["error"]
    assert not gone.exists()


def test_a_request_without_a_token_is_refused(
    daemon: MachineDaemon, tmp_path: Path
) -> None:
    assert "error" in _call(daemon, tmp_path, take_over=None)


def test_the_method_is_advertised(daemon: MachineDaemon) -> None:
    assert TAKE_OVER_METHOD in daemon._supported_rpc_methods()


def test_the_new_agents_errors_are_not_mixed_with_the_old_ones(
    daemon: MachineDaemon,
) -> None:
    with daemon._open_session_stderr(_SESSION) as old:
        old.write(b"old agent\n")
        old.flush()
        with daemon._open_session_stderr(_SESSION) as new:
            new.write(b"new agent\n")
        old.write(b"still the old agent\n")

    assert daemon._read_session_stderr_tail(_SESSION) == "new agent"
