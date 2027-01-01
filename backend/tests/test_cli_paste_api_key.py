"""``authenticate_via_browser`` takes a pasted API key or the browser's callback."""

import builtins
import os
import select
import sys
import threading
import types
import urllib.parse
import urllib.request
from collections import deque
from typing import Any, Iterable, Iterator

import pytest

from vicoa import cli


class FakeClock:
    """Each reading moves 10 s on, so the 300 s wait ends after about 30 polls."""

    def __init__(self) -> None:
        self.now = 1000.0

    def time(self) -> float:
        self.now += 10.0
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


def fake_msvcrt(keys: Iterable[str]) -> types.ModuleType:
    pending = deque(keys)
    module = types.ModuleType("msvcrt")

    def kbhit() -> bool:
        return bool(pending)

    def getwch() -> str:
        return pending.popleft()

    setattr(module, "kbhit", kbhit)
    setattr(module, "getwch", getwch)
    return module


def _select_refuses_stdin(*args: object, **kwargs: object) -> None:
    raise OSError(10038, "An operation was attempted on something that is not a socket")


@pytest.fixture
def opened_urls(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    urls: list[str] = []
    monkeypatch.setattr(cli, "_open_auth_url", urls.append)
    monkeypatch.setattr(cli, "time", FakeClock())
    return urls


@pytest.fixture
def windows_console(
    monkeypatch: pytest.MonkeyPatch, opened_urls: list[str]
) -> Iterator[pytest.MonkeyPatch]:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(select, "select", _select_refuses_stdin)
    yield monkeypatch


def test_windows_reads_a_pasted_key_without_the_browser(
    windows_console: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    key = "vk_test.alpha-123_XYZ"
    windows_console.setitem(sys.modules, "msvcrt", fake_msvcrt([*key, "\r"]))
    threads_before = set(threading.enumerate())

    assert cli.authenticate_via_browser("http://127.0.0.1:9") == key

    assert set(threading.enumerate()) - threads_before == set()
    out = capsys.readouterr().out
    assert f"{key}\n✓ Token received!" in out


def test_windows_backspace_and_blank_lines(
    windows_console: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    keys = ["\r", " ", "\r", "\xe0", "H", "a", "b", "c", "X", "\b", "\r"]
    windows_console.setitem(sys.modules, "msvcrt", fake_msvcrt(keys))

    assert cli.authenticate_via_browser("http://127.0.0.1:9") == "abc"

    assert " abcX\b \b\n✓ Token received!" in capsys.readouterr().out


def test_windows_ctrl_c_read_from_the_console_interrupts_and_stops_the_server(
    windows_console: pytest.MonkeyPatch,
) -> None:
    windows_console.setitem(sys.modules, "msvcrt", fake_msvcrt(["a", "\x03"]))
    threads_before = set(threading.enumerate())

    with pytest.raises(KeyboardInterrupt):
        cli.authenticate_via_browser("http://127.0.0.1:9")

    assert set(threading.enumerate()) - threads_before == set()


def test_posix_reads_the_pasted_line_from_stdin(
    monkeypatch: pytest.MonkeyPatch,
    opened_urls: list[str],
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    imported: list[str] = []
    real_import = builtins.__import__

    def recording_import(name: str, *args: Any, **kwargs: Any) -> types.ModuleType:
        imported.append(name)
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", recording_import)
    read_fd, write_fd = os.pipe()
    os.write(write_fd, b"key\n")
    os.close(write_fd)
    with os.fdopen(read_fd, "r") as stdin:
        monkeypatch.setattr(sys, "stdin", stdin)

        assert cli.authenticate_via_browser("http://127.0.0.1:9") == "key"

    assert "select" in imported
    assert "msvcrt" not in imported
    assert "✓ Token received!" in capsys.readouterr().out


def test_browser_callback_connects_and_says_so_once(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(cli, "time", FakeClock())
    read_fd, write_fd = os.pipe()
    statuses: list[int] = []
    callers: list[threading.Thread] = []

    def browser_clicks_connect(url: str) -> None:
        query = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
        callback = "http://127.0.0.1:{}/?{}".format(
            query["port"][0],
            urllib.parse.urlencode(
                {"state": query["state"][0], "api_key": "browser-key"}
            ),
        )

        def call() -> None:
            with urllib.request.urlopen(callback, timeout=5) as response:
                statuses.append(response.status)

        caller = threading.Thread(target=call)
        caller.start()
        callers.append(caller)

    monkeypatch.setattr(cli, "_open_auth_url", browser_clicks_connect)
    try:
        with os.fdopen(read_fd, "r") as stdin:
            monkeypatch.setattr(sys, "stdin", stdin)

            assert cli.authenticate_via_browser("http://127.0.0.1:9") == "browser-key"
    finally:
        os.close(write_fd)
        for caller in callers:
            caller.join(timeout=5)

    assert statuses == [200]
    out = capsys.readouterr().out
    assert "\nWelcome to Vicoa\n" in out
    assert "OWelcome" not in out
    assert out.count("✓ Vicoa CLI connected!") == 1
