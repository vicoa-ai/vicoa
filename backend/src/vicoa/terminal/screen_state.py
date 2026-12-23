"""Terminal modes a replayed scrollback must restore.

A reattaching client replays only the tail of a pty's output, so a mode switched
on before that tail (a full-screen program's alternate screen, application
cursor keys, mouse reporting, bracketed paste) would be missing from the fresh
emulator. :class:`ScreenModes` follows those DEC private modes as output streams
past, and builds the sequences that put a fresh emulator back in the same state.
"""

from __future__ import annotations

import re

_PRIVATE_MODE = re.compile(rb"\x1b\[\?([0-9;]{1,32})([hl])")
_ALT_SCREEN_MODES = frozenset({47, 1047, 1049})
_TRACKED_MODES = frozenset(
    {
        1,  # application cursor keys
        25,  # cursor visible
        1000,  # mouse: clicks
        1002,  # mouse: drags
        1003,  # mouse: all motion
        1004,  # focus in/out
        1005,  # mouse: UTF-8 coordinates
        1006,  # mouse: SGR coordinates
        1015,  # mouse: urxvt coordinates
        2004,  # bracketed paste
    }
)
# Longest sequence the regex accepts: ESC [ ? + 32 parameter bytes + final.
_TAIL_BYTES = 36


class ScreenModes:
    """Mode state of one pty's output stream. Not thread-safe: feed it from the
    pty's single reader, and read it under the same lock as the scrollback."""

    def __init__(self) -> None:
        self.alt_screen = False
        self._modes: dict[int, bool] = {}
        self._tail = b""

    def feed(self, chunk: bytes) -> None:
        data = self._tail + chunk
        for match in _PRIVATE_MODE.finditer(data):
            # Seen whole in the previous chunk's tail: counted then.
            if match.end() <= len(self._tail):
                continue
            enabled = match.group(2) == b"h"
            for part in match.group(1).split(b";"):
                if not part:
                    continue
                mode = int(part)
                if mode in _ALT_SCREEN_MODES:
                    self.alt_screen = enabled
                elif mode in _TRACKED_MODES:
                    self._modes[mode] = enabled
        self._tail = data[-_TAIL_BYTES:]

    def replay_prefix(self, body: bytes) -> bytes:
        """What to write before ``body``: the alternate screen, when the program
        entered it before ``body`` starts (``body`` then has no switch of its
        own, and without this its frames would land in the main scrollback)."""
        if self.alt_screen and not _has_alt_screen_switch(body):
            return b"\x1b[?1049h"
        return b""

    def replay_suffix(self) -> bytes:
        return b"".join(
            f"\x1b[?{mode}{'h' if enabled else 'l'}".encode("ascii")
            for mode, enabled in sorted(self._modes.items())
        )


def _has_alt_screen_switch(body: bytes) -> bool:
    for match in _PRIVATE_MODE.finditer(body):
        for part in match.group(1).split(b";"):
            if part and int(part) in _ALT_SCREEN_MODES:
                return True
    return False
