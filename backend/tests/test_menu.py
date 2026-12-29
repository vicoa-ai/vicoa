"""The arrow-key list, driven through a real pseudo-terminal."""

from __future__ import annotations

import os
import select
import sys
import time

import pytest

if sys.platform == "win32":
    pytest.skip("needs a POSIX pseudo-terminal", allow_module_level=True)

import pty

_PROGRAM = """
import sys
from vicoa import menu
print("CAN_ASK", menu.can_ask())
try:
    print("PICKED", menu.choose(["one", "two", "three"], timeout={timeout}))
except KeyboardInterrupt:
    print("INTERRUPTED")
"""


def _read_until(fd: int, text: str, seconds: float = 15) -> str:
    seen = ""
    deadline = time.monotonic() + seconds
    while text not in seen and time.monotonic() < deadline:
        if select.select([fd], [], [], 0.1)[0]:
            try:
                seen += os.read(fd, 4096).decode()
            except OSError:
                break
    assert text in seen, seen
    return seen


def _pick(*keys: str, timeout: float | None = None, pause: float = 0) -> str:
    pid, fd = pty.fork()
    if pid == 0:
        os.execv(
            sys.executable, [sys.executable, "-c", _PROGRAM.format(timeout=timeout)]
        )
    try:
        _read_until(fd, "three")
        for key in keys:
            os.write(fd, key.encode())
            time.sleep(pause)
        seen = _read_until(fd, "\n", 15) if not keys else ""
        while "PICKED" not in seen and "INTERRUPTED" not in seen:
            seen += _read_until(fd, "\n")
        return seen.strip().splitlines()[-1]
    finally:
        os.close(fd)
        os.waitpid(pid, 0)


DOWN, UP = "\x1b[B", "\x1b[A"


@pytest.mark.parametrize(
    "keys, result",
    [
        (["\r"], "PICKED 0"),
        ([DOWN, DOWN, "\r"], "PICKED 2"),
        ([UP, "\r"], "PICKED 2"),
        (["\x1bOB", "\r"], "PICKED 1"),
        (["2"], "PICKED 1"),
        (["9", "x", "\r"], "PICKED 0"),
        (["\x1b"], "PICKED None"),
        (["\x03"], "INTERRUPTED"),
    ],
)
def test_keys(keys: list[str], result: str) -> None:
    assert result in _pick(*keys, pause=0.02)


def test_nobody_answering_gives_up() -> None:
    assert "PICKED None" in _pick(timeout=0.3)


def test_the_first_key_stops_the_clock() -> None:
    assert "PICKED 1" in _pick(DOWN, "\r", timeout=0.5, pause=0.9)


def test_a_background_job_is_not_asked() -> None:
    """Reading a key there would suspend it, and the daemon with it."""
    pid, fd = pty.fork()
    if pid == 0:
        program = (
            "import os\nif os.fork():\n    os.wait()\nelse:\n    os.setpgid(0, 0)\n"
        )
        program += "    from vicoa import menu\n    print('CAN_ASK', menu.can_ask())\n"
        os.execv(sys.executable, [sys.executable, "-c", program])
    try:
        assert "CAN_ASK False" in _read_until(fd, "CAN_ASK False")
    finally:
        os.close(fd)
        os.waitpid(pid, 0)
