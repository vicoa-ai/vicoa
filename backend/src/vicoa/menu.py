"""A list to pick from with the arrow keys, drawn in the terminal."""

from __future__ import annotations

import os
import shutil
import sys
import time
from collections.abc import Callable, Sequence
from contextlib import contextmanager
from typing import Iterator, Literal

# Not when first needed: an upgrade can replace the files of a packaged build
# before it asks its next question.
if os.name == "nt":
    import msvcrt
else:
    import select
    import termios
    import tty

Key = Literal["up", "down", "enter", "escape", "interrupt", "end"]
# Waits up to this many seconds (forever for None) for a key: a named one, the
# character typed, or None when the time is up.
ReadKey = Callable[[float | None], Key | str | None]

_RESET = "\x1b[0m"
_CHOSEN = "\x1b[36m\x1b[1m"
_DIM = "\x1b[2m"

# How long after an Esc byte the rest of an arrow key's sequence can take, over
# a slow SSH connection too.
_ESCAPE_SEQUENCE_SECONDS = 0.1


def can_ask() -> bool:
    """Whether a person is at this terminal to answer."""
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        return False
    if os.name == "nt":
        return True
    # The system suspends a job started with `&` as soon as it reads a key.
    return os.tcgetpgrp(sys.stdin.fileno()) == os.getpgrp()


def _enable_windows_vt() -> None:
    """Turn on ANSI escape processing for the Windows console; no-op elsewhere.

    Modern terminals (Windows Terminal, PowerShell 7) enable this already, but
    legacy conhost does not, so the cursor-movement escapes below would print
    literally. Best-effort: any failure just leaves the console as-is.
    """
    if os.name != "nt":
        return
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        STD_OUTPUT_HANDLE = -11
        ENABLE_VIRTUAL_TERMINAL_PROCESSING = 0x0004
        handle = kernel32.GetStdHandle(STD_OUTPUT_HANDLE)
        mode = ctypes.c_uint32()
        if kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
            kernel32.SetConsoleMode(
                handle, mode.value | ENABLE_VIRTUAL_TERMINAL_PROCESSING
            )
    except Exception:
        pass


@contextmanager
def _windows_keys() -> Iterator[ReadKey]:
    def read(timeout: float | None) -> Key | str | None:
        deadline = None if timeout is None else time.monotonic() + timeout
        while not msvcrt.kbhit():  # type: ignore[attr-defined]
            if deadline is not None and time.monotonic() >= deadline:
                return None
            time.sleep(0.03)
        char = msvcrt.getwch()  # type: ignore[attr-defined]
        if char in ("\x00", "\xe0"):
            # An arrow key is a prefix, then H (up) or P (down).
            second = msvcrt.getwch()  # type: ignore[attr-defined]
            return {"H": "up", "P": "down"}.get(second, "")
        return {"\r": "enter", "\x1b": "escape", "\x03": "interrupt"}.get(char, char)

    _enable_windows_vt()
    yield read


@contextmanager
def _posix_keys() -> Iterator[ReadKey]:
    fd = sys.stdin.fileno()

    def read(timeout: float | None) -> Key | str | None:
        if not select.select([fd], [], [], timeout)[0]:
            return None
        # Straight from the terminal: sys.stdin would read ahead and hide the
        # rest of an arrow key from select().
        data = os.read(fd, 1)
        if not data or data == b"\x04":
            return "end"
        if data == b"\x03":
            return "interrupt"
        if data in (b"\r", b"\n"):
            return "enter"
        if data != b"\x1b":
            return data.decode("ascii", "ignore")
        if not select.select([fd], [], [], _ESCAPE_SEQUENCE_SECONDS)[0]:
            return "escape"
        return {b"[A": "up", b"[B": "down", b"OA": "up", b"OB": "down"}.get(
            os.read(fd, 8), ""
        )

    before = termios.tcgetattr(fd)
    try:
        tty.setraw(fd)
        yield read
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, before)


def _draw(options: Sequence[str], selected: int, hint: str) -> int:
    # A line that wraps would leave the cursor in the wrong place for the redraw.
    width = max(shutil.get_terminal_size().columns - 3, 10)
    lines = [
        f"{_CHOSEN}> {option[:width]}{_RESET}"
        if index == selected
        else f"  {_DIM}{option[:width]}{_RESET}"
        for index, option in enumerate(options)
    ]
    if hint:
        lines += ["", f"  {_DIM}{hint[:width]}{_RESET}"]
    sys.stdout.write("".join(f"{line}\r\n" for line in lines))
    sys.stdout.flush()
    return len(lines)


def _erase(lines: int) -> None:
    sys.stdout.write("\x1b[1A\x1b[2K" * lines)
    sys.stdout.flush()


def choose(
    options: Sequence[str], *, hint: str = "", timeout: float | None = None
) -> int | None:
    """The index of the option picked with the arrows, or with its number.

    ``None`` for Esc, or when no key is pressed within ``timeout`` seconds; the
    first key stops that clock. Ctrl-C raises ``KeyboardInterrupt``. Call it only
    when :func:`can_ask`.
    """
    selected = 0
    with _windows_keys() if os.name == "nt" else _posix_keys() as read_key:
        drawn = _draw(options, selected, hint)
        while True:
            key = read_key(timeout)
            if key in (None, "escape", "end"):
                _erase(drawn)
                return None
            if key == "interrupt":
                _erase(drawn)
                raise KeyboardInterrupt
            timeout = None
            if key == "enter":
                _erase(drawn)
                return selected
            if key.isdigit() and 1 <= int(key) <= len(options):
                _erase(drawn)
                return int(key) - 1
            step = {"up": -1, "down": 1}.get(key, 0)
            if step:
                selected = (selected + step) % len(options)
                _erase(drawn)
                drawn = _draw(options, selected, hint)
