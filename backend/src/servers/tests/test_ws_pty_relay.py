"""What a viewing client gets when a daemon streams a remote terminal."""

from servers.api.ws_handler import daemon_pty_frame


def test_output_keeps_its_offset() -> None:
    frame = daemon_pty_frame(
        {"type": "pty-output", "pty_id": "p1", "data": "aGk=", "offset": 42, "x": 1}
    )
    assert frame == {"type": "pty-output", "pty_id": "p1", "data": "aGk=", "offset": 42}


def test_output_from_a_daemon_without_offsets_has_none() -> None:
    frame = daemon_pty_frame({"type": "pty-output", "pty_id": "p1", "data": "aGk="})
    assert frame == {"type": "pty-output", "pty_id": "p1", "data": "aGk="}


def test_a_malformed_offset_is_dropped() -> None:
    for offset in ("42", True, 4.2):
        frame = daemon_pty_frame(
            {"type": "pty-output", "pty_id": "p1", "data": "", "offset": offset}
        )
        assert "offset" not in frame


def test_exit_carries_the_code() -> None:
    frame = daemon_pty_frame({"type": "pty-exit", "pty_id": "p1", "exit_code": 0})
    assert frame == {"type": "pty-exit", "pty_id": "p1", "exit_code": 0}
