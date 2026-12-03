"""The spawn RPC holds until the child registers, and reports why it didn't.

Covers vicoa/session_markers.py (runner → daemon signal) and
MachineDaemon._wait_for_registration (the daemon side of the same contract).
"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

import pytest

from vicoa import session_markers
from vicoa.machine_daemon import MachineDaemon
from vicoa.session_markers import (
    clear_session_registered,
    mark_session_registered,
    registered_marker_path,
)


@pytest.fixture(autouse=True)
def _home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(Path, "home", staticmethod(lambda: tmp_path))
    return tmp_path


@pytest.fixture
def daemon() -> MachineDaemon:
    return MachineDaemon(api_key="test-key", base_url="http://localhost:0")


class _FakeProcess:
    """Just enough of Popen for the wait loop."""

    def __init__(self, exit_code: int | None = None) -> None:
        self._exit_code = exit_code
        self.terminated = False

    def poll(self) -> int | None:
        return self._exit_code

    def terminate(self) -> None:
        self.terminated = True
        self._exit_code = -15


# ----- marker -----


def test_marker_round_trip(_home: Path) -> None:
    mark_session_registered("s1")
    assert registered_marker_path("s1").exists()
    assert registered_marker_path("s1").is_relative_to(_home)
    clear_session_registered("s1")
    assert not registered_marker_path("s1").exists()
    # Idempotent.
    clear_session_registered("s1")


def test_marker_write_never_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    def _boom(*_: Any, **__: Any) -> None:
        raise OSError("read-only fs")

    monkeypatch.setattr(session_markers.Path, "write_bytes", _boom)
    mark_session_registered("s1")  # must not raise


# ----- daemon wait -----


def test_wait_returns_once_the_marker_appears(daemon: MachineDaemon) -> None:
    process = _FakeProcess()
    threading.Timer(0.1, mark_session_registered, args=("s1",)).start()

    assert daemon._wait_for_registration("s1", process, timeout=2.0) is None  # type: ignore[arg-type]
    # Consumed: the marker does not linger for the next run of this id.
    assert not registered_marker_path("s1").exists()
    assert not process.terminated


def test_wait_reports_the_reason_the_child_gave(
    daemon: MachineDaemon, _home: Path
) -> None:
    stderr = daemon._session_stderr_path("s1")
    stderr.parent.mkdir(parents=True)
    stderr.write_text("Traceback ...\nFatal error before registration: 503 busy\n")

    failure = daemon._wait_for_registration(
        "s1", _FakeProcess(exit_code=1), timeout=2.0
    )  # type: ignore[arg-type]

    assert failure is not None
    assert failure.code == "exited_early"
    assert failure.exit_code == 1
    assert failure.message == "Couldn't start the session: 503 busy"


def _write_stderr(daemon: MachineDaemon, session_id: str, text: str) -> None:
    stderr = daemon._session_stderr_path(session_id)
    stderr.parent.mkdir(parents=True, exist_ok=True)
    stderr.write_text(text)


def _runner_report(error: object, capsys: pytest.CaptureFixture[str]) -> str:
    """The stderr line a runner writes when it gives up before registering."""
    from integrations.utils.registration import report_fatal_before_registration

    capsys.readouterr()
    report_fatal_before_registration(error)
    return capsys.readouterr().err


def test_wait_says_try_again_when_the_server_never_answered_registration(
    daemon: MachineDaemon, capsys: pytest.CaptureFixture[str]
) -> None:
    from integrations.utils.registration import RegistrationError

    # What the Claude runner leaves when registration runs out of attempts:
    # the retry warnings, its own report, then main()'s log line after it.
    gave_up = RegistrationError(
        "claude: agent instance registration failed after 3 attempts in 20.0s: "
        "TimeoutError"
    )
    _write_stderr(
        daemon,
        "s1",
        "2026-01-05 10:00:08,001 - integrations.headless.claude_code - WARNING - "
        "claude: registration attempt 1/3 failed (TimeoutError: timed out)\n"
        + _runner_report(gave_up, capsys)
        + "2026-01-05 10:00:20,015 - integrations.headless.claude_code - ERROR - "
        f"Fatal error: {gave_up}\n",
    )

    failure = daemon._wait_for_registration(
        "s1", _FakeProcess(exit_code=1), timeout=2.0
    )  # type: ignore[arg-type]

    assert failure is not None
    assert failure.code == "server_unavailable"
    assert failure.exit_code == 1
    assert failure.message == (
        "Couldn't start the session. The Vicoa server at http://localhost:0 "
        "isn't available right now, please try again."
    )


def test_wait_prefers_the_runners_report_over_log_lines_after_it(
    daemon: MachineDaemon, capsys: pytest.CaptureFixture[str]
) -> None:
    _write_stderr(
        daemon,
        "s1",
        _runner_report(RuntimeError("Claude Code is not logged in"), capsys)
        + "2026-01-05 10:00:02,015 - integrations.headless.claude_code - ERROR - "
        "Fatal error: Claude Code is not logged in\n",
    )

    failure = daemon._wait_for_registration(
        "s1", _FakeProcess(exit_code=1), timeout=2.0
    )  # type: ignore[arg-type]

    assert failure is not None
    assert failure.code == "exited_early"
    assert failure.message == "Couldn't start the session: Claude Code is not logged in"


def test_wait_shows_the_first_line_of_a_multiline_report(
    daemon: MachineDaemon, capsys: pytest.CaptureFixture[str]
) -> None:
    # The pi and antigravity runners report a chat-ready paragraph.
    _write_stderr(
        daemon,
        "s1",
        _runner_report(
            "Pi couldn't start: no model is configured.\n\n"
            "If this looks like a Vicoa bug, please report it.",
            capsys,
        ),
    )

    failure = daemon._wait_for_registration(
        "s1", _FakeProcess(exit_code=1), timeout=2.0
    )  # type: ignore[arg-type]

    assert failure is not None
    assert failure.message == (
        "Couldn't start the session: Pi couldn't start: no model is configured."
    )


def test_wait_finds_a_report_that_carries_a_full_agent_tail(
    daemon: MachineDaemon, capsys: pytest.CaptureFixture[str]
) -> None:
    from integrations.headless.pi_family.protocol import startup_failure_message

    # The report embeds up to 4,000 characters of the agent's own stderr, here
    # three bytes each, and teardown logs follow it.
    agent_stderr = "\n".join(f"第{i:03d}行 代理输出" for i in range(500))[-4000:]
    _write_stderr(
        daemon,
        "s1",
        _runner_report(
            startup_failure_message(
                "Pi", stderr_tail=agent_stderr, reason="the handshake timed out"
            ),
            capsys,
        )
        + "2026-01-05 10:00:03,100 - integrations.headless.pi_family.runner - INFO - "
        "pi_family: agent closed\n",
    )

    failure = daemon._wait_for_registration(
        "s1", _FakeProcess(exit_code=1), timeout=2.0
    )  # type: ignore[arg-type]

    assert failure is not None
    assert failure.message == (
        "Couldn't start the session: Pi couldn't start: the handshake timed out."
    )


def test_wait_strips_the_log_prefix_from_the_last_line(daemon: MachineDaemon) -> None:
    # No report line (the runner died before run() could write one).
    _write_stderr(
        daemon,
        "s1",
        "2026-01-05 10:00:01,500 - integrations.headless.claude_code - ERROR - "
        "Fatal error: unknown model 'alpha'\n",
    )

    failure = daemon._wait_for_registration(
        "s1", _FakeProcess(exit_code=1), timeout=2.0
    )  # type: ignore[arg-type]

    assert failure is not None
    assert failure.code == "exited_early"
    assert failure.message == (
        "Couldn't start the session: Fatal error: unknown model 'alpha'"
    )


def test_wait_reports_generic_message_when_stderr_is_empty(
    daemon: MachineDaemon,
) -> None:
    failure = daemon._wait_for_registration(
        "s1", _FakeProcess(exit_code=2), timeout=2.0
    )  # type: ignore[arg-type]
    assert failure is not None
    assert failure.code == "exited_early"
    assert failure.exit_code == 2
    assert failure.message == (
        "Couldn't start the session. The agent exited unexpectedly, please try again."
    )


def test_wait_terminates_a_child_that_never_registers(daemon: MachineDaemon) -> None:
    process = _FakeProcess()
    failure = daemon._wait_for_registration("s1", process, timeout=0.2, interval=0.02)  # type: ignore[arg-type]
    assert failure is not None
    assert failure.code == "registration_timeout"
    assert failure.message == (
        "Couldn't start the session. It didn't come online in time, please try again."
    )
    assert process.terminated


def test_wait_budget_fits_under_the_rpc_timeout() -> None:
    from shared.websocket.rpc import DEFAULT_TIMEOUT
    from vicoa.machine_daemon import REGISTRATION_WAIT_SECONDS
    from integrations.utils.registration import REGISTRATION_TOTAL_BUDGET_SECONDS

    # Runner budget < daemon wait (process-start slack) < server RPC timeout.
    assert REGISTRATION_TOTAL_BUDGET_SECONDS < REGISTRATION_WAIT_SECONDS
    assert REGISTRATION_WAIT_SECONDS < DEFAULT_TIMEOUT


# ----- runners never mint a row for a failure that happened before registration -----


def test_acp_startup_failure_before_registration_goes_to_stderr(
    capsys: pytest.CaptureFixture[str],
) -> None:
    from types import SimpleNamespace
    from unittest.mock import Mock

    from integrations.headless.acp_base import ACPWrapperBase

    wrapper = ACPWrapperBase.__new__(ACPWrapperBase)
    wrapper.vicoa_client = Mock()
    wrapper.config = SimpleNamespace(agent_instance_id="inst-1", agent_type="acp")
    wrapper.log = lambda message: None
    wrapper._registered = False

    wrapper._report_startup_failure(RuntimeError("503 busy"))

    # Posting would create the instance row; stderr is what the daemon reads.
    wrapper.vicoa_client.send_message.assert_not_called()
    assert "Fatal error before registration: 503 busy" in capsys.readouterr().err


async def test_pi_startup_failure_before_registration_goes_to_stderr(
    capsys: pytest.CaptureFixture[str],
) -> None:
    from unittest.mock import AsyncMock

    from integrations.headless.pi_family.runner import PiFamilyRunner

    runner = PiFamilyRunner.__new__(PiFamilyRunner)
    runner.vicoa_client = AsyncMock()
    runner.session_id = "inst-1"
    runner.agent_name = "pi"
    runner._registered = False

    await runner._report_startup_failure("pi couldn't start: 503 busy")

    runner.vicoa_client.send_message.assert_not_called()
    assert "Fatal error before registration" in capsys.readouterr().err


def test_runner_report_marks_a_registration_the_server_never_accepted(
    capsys: pytest.CaptureFixture[str],
) -> None:
    from integrations.utils.registration import (
        FATAL_BEFORE_REGISTRATION,
        SERVER_UNAVAILABLE_BEFORE_REGISTRATION,
        RegistrationError,
    )

    gave_up = _runner_report(RegistrationError("claude: gave up"), capsys)
    other = _runner_report(RuntimeError("503 busy"), capsys)

    assert gave_up == f"{SERVER_UNAVAILABLE_BEFORE_REGISTRATION}claude: gave up\n"
    assert other == f"{FATAL_BEFORE_REGISTRATION}503 busy\n"


@pytest.mark.parametrize(
    "module_name, class_name",
    [
        ("integrations.headless.pi_family.runner", "PiFamilyRunner"),
        ("integrations.headless.antigravity.runner", "AntigravityRunner"),
    ],
)
async def test_runner_that_gives_up_registering_tells_the_daemon_to_retry(
    module_name: str,
    class_name: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    import importlib
    from unittest.mock import AsyncMock, Mock

    from integrations.utils.registration import (
        SERVER_UNAVAILABLE_BEFORE_REGISTRATION,
        RegistrationError,
    )
    from vicoa.standby import STANDBY_ENV

    module = importlib.import_module(module_name)
    monkeypatch.delenv(STANDBY_ENV, raising=False)
    monkeypatch.setattr(module, "AsyncVicoaClient", Mock())
    runner = getattr(module, class_name).__new__(getattr(module, class_name))
    runner.api_key = "test-key"
    runner.base_url = "http://localhost:0"
    runner.session_id = "inst-1"
    runner.is_resuming = False
    runner._registered = False
    runner._install_signal_handlers = lambda: None
    runner._register = AsyncMock(side_effect=RegistrationError("pi: gave up"))
    runner._teardown = AsyncMock()

    assert await runner.run() == 1

    err = capsys.readouterr().err
    assert f"{SERVER_UNAVAILABLE_BEFORE_REGISTRATION}pi: gave up" in err.splitlines()
