from __future__ import annotations

from vicoa.terminal.screen_state import ScreenModes


def test_alt_screen_follows_the_last_switch() -> None:
    modes = ScreenModes()
    modes.feed(b"$ vim\r\n\x1b[?1049h~ file")
    assert modes.alt_screen
    modes.feed(b"\x1b[?1049l$ ")
    assert not modes.alt_screen


def test_a_switch_split_across_chunks_counts() -> None:
    modes = ScreenModes()
    modes.feed(b"output\x1b[?10")
    modes.feed(b"49h")
    assert modes.alt_screen


def test_a_switch_still_in_the_tail_is_not_counted_again() -> None:
    modes = ScreenModes()
    modes.feed(b"\x1b[?2004h")
    modes.feed(b"\x1b[?2004l")
    modes.feed(b"x")
    assert modes.replay_suffix() == b"\x1b[?2004l"


def test_combined_parameters_each_count() -> None:
    modes = ScreenModes()
    modes.feed(b"\x1b[?1000;1006h")
    assert modes.replay_suffix() == b"\x1b[?1000h\x1b[?1006h"


def test_replay_enters_the_alt_screen_only_when_the_body_does_not() -> None:
    modes = ScreenModes()
    modes.feed(b"\x1b[?1h\x1b[?2004h\x1b[?1049h")
    assert modes.replay_prefix(b"frame") == b"\x1b[?1049h"
    assert modes.replay_prefix(b"\x1b[?1049hframe") == b""
    assert modes.replay_suffix() == b"\x1b[?1h\x1b[?2004h"


def test_untracked_modes_are_left_alone() -> None:
    modes = ScreenModes()
    modes.feed(b"\x1b[?7l\x1b[?12h")
    assert modes.replay_suffix() == b""
    assert not modes.alt_screen
