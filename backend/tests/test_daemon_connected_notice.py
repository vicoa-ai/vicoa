"""After a connect, the terminal says the computer is connected and where to start.

`vicoa daemon` (and a bare `vicoa` on Windows, which runs it) prints it once,
after the server accepted the registration. A bare `vicoa` on Mac and Linux
without Claude Code says the computer is connected only when its daemon has
registered it.

No DB and never the real ~/.vicoa state file: the server is a local HTTP
server that answers `/api/v1/machines/register`.
"""

from __future__ import annotations

import io
import json
import os
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

from integrations.cli_wrappers.claude_code import wrapper as claude_wrapper
from integrations.cli_wrappers.claude_code.wrapper import (
    ClaudeWrapper,
    claude_missing_message,
)
from vicoa import cli
from vicoa import machine_daemon as md
from vicoa.machine_daemon import (
    MachineDaemon,
    connected_notice,
    wait_for_registered_daemon,
    web_address,
)
from vicoa.machine_state import read_daemon_entry, update_daemon_entry
from vicoa.sdk.exceptions import AuthenticationError, MachineLimitReached

HOSTED_NOTICE = connected_notice(web_url="https://vicoa.ai", foreground=False)


class _RegisterServer:
    """Answers the register call with ``status``; counts the calls."""

    def __init__(self, status: int, body: dict) -> None:
        self.status = status
        self.body = body
        self.calls = 0
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                self.rfile.read(length)
                outer.calls += 1
                data = json.dumps(outer.body).encode()
                self.send_response(outer.status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, format: str, *args: object) -> None:
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


ACCEPTED = {
    "machine_id": "m-1",
    "display_name": "alpha",
    "hostname": "alpha",
    "platform": "test",
}


@pytest.fixture
def state_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Points the daemon's state reads and writes at a temp file."""
    path = tmp_path / "state.json"
    monkeypatch.setattr(
        md,
        "update_daemon_entry",
        lambda base_url, updates, state_path=path: update_daemon_entry(
            base_url, updates, state_path
        ),
    )
    monkeypatch.setattr(
        md,
        "read_daemon_entry",
        lambda base_url, state_path=path: read_daemon_entry(base_url, state_path),
    )
    monkeypatch.setattr(md, "migrate_legacy_flat_state", lambda base_url: None)
    return path


def _server(status: int, body: dict) -> Iterator[_RegisterServer]:
    server = _RegisterServer(status, body)
    try:
        yield server
    finally:
        server.close()


@pytest.fixture
def accepting_server() -> Iterator[_RegisterServer]:
    yield from _server(200, ACCEPTED)


def _daemon(base_url: str, monkeypatch: pytest.MonkeyPatch) -> MachineDaemon:
    daemon = MachineDaemon(api_key="test-key", base_url=base_url)
    monkeypatch.setattr(daemon, "_detect_available_agents", lambda: {"claude": True})
    daemon.connected_notice = HOSTED_NOTICE
    return daemon


# -- the daemon's line ---------------------------------------------------------


def test_the_connected_line_prints_once_after_the_server_accepts(
    accepting_server: _RegisterServer,
    state_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    daemon = _daemon(accepting_server.url, monkeypatch)

    daemon.register_machine()
    daemon.register_machine()

    out = capsys.readouterr().out
    assert accepting_server.calls == 2
    assert out.count("This computer is connected to Vicoa.") == 1
    assert (
        "Start a session from New Session in the Vicoa app: "
        "https://vicoa.ai/dashboard/sessions/new" in out
    )
    # Support still reads the machine id from the daemon's own line.
    assert out.count("[daemon] machine registered as m-1") == 2


@pytest.mark.parametrize(
    ("status", "body", "error"),
    [
        (
            402,
            {"detail": "no room", "capability": "limit.machines"},
            MachineLimitReached,
        ),
        (401, {"detail": "invalid key"}, AuthenticationError),
    ],
)
def test_a_refused_registration_says_nothing_about_being_connected(
    status: int,
    body: dict,
    error: type[Exception],
    state_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    for server in _server(status, body):
        daemon = _daemon(server.url, monkeypatch)
        with pytest.raises(error):
            daemon.register_machine()
        assert "connected" not in capsys.readouterr().out
        assert read_daemon_entry(server.url, state_path).get("registered_pid") is None


def test_run_daemon_hands_the_notice_to_the_daemon(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[str | None] = []
    monkeypatch.setattr(
        MachineDaemon, "run", lambda self: seen.append(self.connected_notice)
    )

    md.run_daemon(api_key="k", base_url="http://127.0.0.1:1", connected_notice="hello")

    assert seen == ["hello"]


# -- foreground or not -----------------------------------------------------------


def test_only_the_foreground_line_says_to_keep_the_window_open() -> None:
    foreground = connected_notice(web_url=None, foreground=True)
    background = connected_notice(web_url=None, foreground=False)

    assert "Keep this window open" in foreground
    assert "Keep this window open" not in background
    assert background == (
        "This computer is connected to Vicoa.\n"
        "Start a session from New Session in the Vicoa app."
    )
    assert foreground.isascii() and background.isascii()


class _Stdout(io.StringIO):
    def __init__(self, tty: bool) -> None:
        super().__init__()
        self._tty = tty

    def isatty(self) -> bool:
        return self._tty


@pytest.mark.parametrize("tty", [True, False])
def test_vicoa_daemon_asks_for_the_window_only_on_a_terminal(
    tty: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The daemon `vicoa` starts for you writes to DEVNULL
    (`ensure_background_daemon_running`), so nobody reads its line either way."""
    notices: list[str | None] = []
    monkeypatch.setattr(cli, "find_running_daemon_pid", lambda base_url: None)
    monkeypatch.setattr(cli, "migrate_legacy_flat_state", lambda base_url: None)
    monkeypatch.setattr(
        cli, "run_daemon", lambda **kwargs: notices.append(kwargs["connected_notice"])
    )
    monkeypatch.setattr(cli.sys, "stdout", _Stdout(tty))
    args = SimpleNamespace(
        base_url="https://agents.vicoa.ai",
        auth_url="https://vicoa.ai",
        api_key="k",
        local_listener=False,
        local_only=False,
        takeover=False,
    )

    cli.cmd_machine_daemon(args)

    assert len(notices) == 1
    notice = notices[0] or ""
    assert "https://vicoa.ai/dashboard/sessions/new" in notice
    assert ("Keep this window open" in notice) is tty


@pytest.mark.parametrize(
    ("base_url", "auth_url", "expected"),
    [
        ("https://agents.vicoa.ai", "https://vicoa.ai", "https://vicoa.ai"),
        ("https://agents.vicoa.ai/", "https://vicoa.ai/", "https://vicoa.ai"),
        (
            "https://vicoa.example.com",
            "https://vicoa.example.com",
            "https://vicoa.example.com",
        ),
        ("http://localhost:8080", "http://localhost:3000", "http://localhost:3000"),
        # A self-hosted server with no sign-in URL of its own: never vicoa.ai.
        ("https://vicoa.example.com", "https://vicoa.ai", None),
        ("https://vicoa.example.com", None, None),
    ],
)
def test_the_web_address_belongs_to_the_server(
    base_url: str, auth_url: str | None, expected: str | None
) -> None:
    assert web_address(base_url, auth_url) == expected


# -- is a daemon connected? -------------------------------------------------------


def test_a_registered_daemon_counts_as_connected(
    accepting_server: _RegisterServer,
    state_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Through the daemon's own writes. The entry starts with this PID's
    registration from before, which the new attempt has to clear until the
    server answers."""
    monkeypatch.setattr(
        md, "find_running_daemon_pid", lambda base_url, state_path: os.getpid()
    )
    update_daemon_entry(
        accepting_server.url, {"registered_pid": os.getpid()}, state_path
    )
    daemon = _daemon(accepting_server.url, monkeypatch)
    during: list[bool] = []
    real_post = daemon._post

    def post_and_check(path: str, payload: dict | None = None):
        during.append(
            wait_for_registered_daemon(
                accepting_server.url, timeout_seconds=0, state_path=state_path
            )
        )
        return real_post(path, payload)

    monkeypatch.setattr(daemon, "_post", post_and_check)

    daemon.register_machine()

    assert during == [False]
    assert wait_for_registered_daemon(
        accepting_server.url, timeout_seconds=0, state_path=state_path
    )


def test_no_daemon_is_not_connected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        md, "find_running_daemon_pid", lambda base_url, state_path: None
    )
    started = time.monotonic()

    assert not wait_for_registered_daemon(
        "https://agents.vicoa.ai", state_path=tmp_path / "s.json"
    )
    assert time.monotonic() - started < 1


def test_a_daemon_still_registering_is_waited_for(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "s.json"
    url = "https://agents.vicoa.ai"
    update_daemon_entry(url, {"daemon_pid": 4242, "registered_pid": None}, path)
    monkeypatch.setattr(
        md, "find_running_daemon_pid", lambda base_url, state_path: 4242
    )
    timer = threading.Timer(
        0.3, update_daemon_entry, (url, {"registered_pid": 4242}, path)
    )
    timer.start()
    try:
        assert wait_for_registered_daemon(url, timeout_seconds=5, state_path=path)
    finally:
        timer.cancel()


@pytest.mark.parametrize(
    "entry",
    [
        {"registered_pid": 1111},  # an earlier daemon's registration
        {"registered_pid": None},  # never accepted
        {"registered_pid": 4242, "machine_limit_at": "2027-01-02T00:00:00Z"},
        {"registered_pid": 4242, "auth_invalid_at": "2027-01-02T00:00:00Z"},
    ],
)
def test_a_daemon_that_has_not_registered_is_not_connected(
    entry: dict, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "s.json"
    url = "https://agents.vicoa.ai"
    update_daemon_entry(url, {"daemon_pid": 4242, **entry}, path)
    monkeypatch.setattr(
        md, "find_running_daemon_pid", lambda base_url, state_path: 4242
    )

    assert not wait_for_registered_daemon(url, timeout_seconds=0.3, state_path=path)


def test_a_daemon_for_another_server_does_not_count(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "s.json"
    update_daemon_entry(
        "https://agents.vicoa.ai", {"daemon_pid": 4242, "registered_pid": 4242}, path
    )
    monkeypatch.setattr(
        md,
        "find_running_daemon_pid",
        lambda base_url, state_path: 4242 if "agents.vicoa.ai" in base_url else None,
    )

    assert not wait_for_registered_daemon("http://localhost:8080", state_path=path)


# -- Claude Code missing ---------------------------------------------------------


def _wrapper_without_claude() -> ClaudeWrapper:
    wrapper = ClaudeWrapper.__new__(ClaudeWrapper)
    wrapper.config = SimpleNamespace(base_url="https://agents.vicoa.ai")  # type: ignore[assignment]  # only base_url is read
    wrapper.log = lambda *a, **k: None  # type: ignore[method-assign]

    def setup() -> None:
        raise FileNotFoundError("claude not found")

    wrapper._setup = setup  # type: ignore[method-assign]
    wrapper._cleanup = lambda: None  # type: ignore[method-assign]
    return wrapper


def test_missing_claude_with_a_connected_daemon_says_so(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    asked: list[str] = []
    monkeypatch.setattr(
        md,
        "wait_for_registered_daemon",
        lambda base_url: asked.append(base_url) or True,
    )

    assert _wrapper_without_claude().run() == 1

    out = capsys.readouterr().out
    assert asked == ["https://agents.vicoa.ai"]
    assert "Error:" not in out
    assert "It is connected to Vicoa" in out
    assert "start a session with another agent from New Session in the Vicoa app" in out
    assert claude_wrapper.CLAUDE_CODE_DOCS_URL in out


def test_missing_claude_without_a_daemon_reads_as_before(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(md, "wait_for_registered_daemon", lambda base_url: False)

    assert _wrapper_without_claude().run() == 1

    assert capsys.readouterr().out == (
        "Error: Claude Code not installed\nGet started: https://code.claude.com/docs\n"
    )


def test_the_message_checks_the_server_it_was_given(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        md, "wait_for_registered_daemon", lambda base_url: base_url.endswith("8080")
    )

    assert "connected" in claude_missing_message("http://localhost:8080")
    assert "connected" not in claude_missing_message("https://agents.vicoa.ai")


class _Pty:
    """Clears ``child_pid`` on close, as ``PTYManager.close`` does."""

    def __init__(self, child_pid: int | None) -> None:
        self.child_pid = child_pid

    def close(self) -> None:
        self.child_pid = None


def _wrapper_for_cleanup(child_pid: int | None) -> ClaudeWrapper:
    wrapper = ClaudeWrapper.__new__(ClaudeWrapper)
    wrapper.config = SimpleNamespace(agent_instance_id="a-1")  # type: ignore[assignment]  # only the id is read
    wrapper.log = lambda *a, **k: None  # type: ignore[method-assign]
    wrapper.running = True
    wrapper.vicoa_client_async = None
    wrapper.vicoa_client_sync = None
    wrapper.debug_log_file = None
    stopped = SimpleNamespace(stop=lambda: None)
    wrapper.input_request_manager = stopped  # type: ignore[assignment]  # only stop() is called
    wrapper.heartbeat = stopped  # type: ignore[assignment]
    wrapper.jsonl_monitor = stopped  # type: ignore[assignment]
    wrapper.pty_manager = _Pty(child_pid)  # type: ignore[assignment]
    return wrapper


def test_no_resume_hint_when_claude_never_started(
    capsys: pytest.CaptureFixture[str],
) -> None:
    _wrapper_for_cleanup(None)._cleanup()

    assert "--resume" not in capsys.readouterr().out


def test_the_resume_hint_stays_once_claude_ran(
    capsys: pytest.CaptureFixture[str],
) -> None:
    _wrapper_for_cleanup(4242)._cleanup()

    assert "vicoa claude --resume a-1" in capsys.readouterr().out
