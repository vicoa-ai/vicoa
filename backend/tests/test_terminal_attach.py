"""Reattaching to a running terminal."""

from __future__ import annotations

import base64
import sys
import threading
import time
from pathlib import Path

import pytest

from vicoa.terminal.rpc import handle_pty_rpc
from vicoa.terminal.service import TerminalService

pytestmark = pytest.mark.skipif(
    sys.platform.startswith("win"), reason="PTY sessions are Unix-only"
)

SLEEP = "sleep 30"


class _Collector:
    def __init__(self) -> None:
        self.output = bytearray()
        self.chunks: list[tuple[int, bytes]] = []
        self.exits: list[str] = []
        self._lock = threading.Lock()

    def on_output(self, pty_id: str, data: bytes, offset: int) -> None:
        with self._lock:
            self.chunks.append((offset, data))
            self.output.extend(data)

    def on_exit(self, pty_id: str, exit_code: int | None) -> None:
        with self._lock:
            self.exits.append(pty_id)

    def wait_for(self, needle: bytes, timeout: float = 10.0) -> bool:
        deadline = time.time() + timeout
        while time.time() < deadline:
            with self._lock:
                if needle in self.output:
                    return True
            time.sleep(0.02)
        return False

    def wait_for_exits(self, count: int, timeout: float = 10.0) -> bool:
        deadline = time.time() + timeout
        while time.time() < deadline:
            with self._lock:
                if len(self.exits) >= count:
                    return True
            time.sleep(0.02)
        return False


@pytest.fixture
def collector() -> _Collector:
    return _Collector()


def _sh(script: str) -> list[str]:
    return ["/bin/sh", "-c", script]


def test_attach_replays_the_output_so_far(
    collector: _Collector, tmp_path: Path
) -> None:
    svc = TerminalService(on_output=collector.on_output, on_exit=collector.on_exit)
    try:
        pty_id = svc.spawn(
            cwd=str(tmp_path),
            cols=100,
            rows=30,
            command=_sh(f"printf 'first-line\\n'; {SLEEP}"),
        )
        assert collector.wait_for(b"first-line")
        snapshot = svc.attach(pty_id)
        assert b"first-line" in snapshot.data
        assert snapshot.offset == len(collector.output)
        assert (snapshot.cols, snapshot.rows) == (100, 30)
        assert not snapshot.alt_screen
    finally:
        svc.shutdown()


def test_output_offsets_count_every_byte(collector: _Collector, tmp_path: Path) -> None:
    svc = TerminalService(on_output=collector.on_output, on_exit=collector.on_exit)
    try:
        svc.spawn(
            cwd=str(tmp_path),
            cols=80,
            rows=24,
            command=_sh(
                f"for i in 1 2 3 4 5; do echo chunk-$i; sleep 0.05; done; {SLEEP}"
            ),
        )
        assert collector.wait_for(b"chunk-5")
        expected = 0
        for offset, data in collector.chunks:
            assert offset == expected
            expected += len(data)
    finally:
        svc.shutdown()


def test_a_trimmed_snapshot_starts_on_a_line(
    collector: _Collector, tmp_path: Path
) -> None:
    svc = TerminalService(
        on_output=collector.on_output, on_exit=collector.on_exit, scrollback_bytes=64
    )
    try:
        pty_id = svc.spawn(
            cwd=str(tmp_path),
            cols=80,
            rows=24,
            command=_sh(
                f"i=0; while [ $i -lt 40 ]; do i=$((i+1)); echo line-$i; done; {SLEEP}"
            ),
        )
        assert collector.wait_for(b"line-40")
        snapshot = svc.attach(pty_id)
        assert len(snapshot.data) <= 64
        assert snapshot.data.startswith(b"line-")
        assert snapshot.data.endswith(b"line-40\r\n")
    finally:
        svc.shutdown()


def test_a_snapshot_reenters_an_alt_screen_it_cut_off(
    collector: _Collector, tmp_path: Path
) -> None:
    svc = TerminalService(
        on_output=collector.on_output, on_exit=collector.on_exit, scrollback_bytes=64
    )
    try:
        pty_id = svc.spawn(
            cwd=str(tmp_path),
            cols=80,
            rows=24,
            command=_sh(
                "printf '\\033[?1049h\\033[?1h'; "
                f"i=0; while [ $i -lt 40 ]; do i=$((i+1)); echo frame-$i; done; {SLEEP}"
            ),
        )
        assert collector.wait_for(b"frame-40")
        snapshot = svc.attach(pty_id)
        assert snapshot.alt_screen
        assert snapshot.data.startswith(b"\x1b[?1049h")
        assert snapshot.data.endswith(b"\x1b[?1h")
    finally:
        svc.shutdown()


def test_attach_to_an_unknown_pty_raises() -> None:
    svc = TerminalService()
    with pytest.raises(KeyError):
        svc.attach("missing")


def test_list_and_kill_all(collector: _Collector, tmp_path: Path) -> None:
    svc = TerminalService(on_output=collector.on_output, on_exit=collector.on_exit)
    try:
        first = svc.spawn(cwd=str(tmp_path), cols=80, rows=24, command=_sh(SLEEP))
        second = svc.spawn(cwd=str(tmp_path), cols=90, rows=20, command=_sh(SLEEP))
        listed = {info.pty_id: info for info in svc.list_ptys()}
        assert set(listed) == {first, second}
        assert listed[second].cwd == str(tmp_path.resolve())
        assert (listed[second].cols, listed[second].rows) == (90, 20)

        svc.kill_all()
        assert collector.wait_for_exits(2)
        assert svc.list_ptys() == []
    finally:
        svc.shutdown()


def test_resize_is_remembered_for_the_next_snapshot(tmp_path: Path) -> None:
    svc = TerminalService()
    try:
        pty_id = svc.spawn(cwd=str(tmp_path), cols=80, rows=24, command=_sh(SLEEP))
        svc.resize(pty_id, cols=132, rows=40)
        snapshot = svc.attach(pty_id)
        assert (snapshot.cols, snapshot.rows) == (132, 40)
    finally:
        svc.shutdown()


def test_rpc_spawn_says_attachable_and_attach_returns_the_snapshot(
    collector: _Collector, tmp_path: Path
) -> None:
    svc = TerminalService(on_output=collector.on_output, on_exit=collector.on_exit)
    try:
        spawn = handle_pty_rpc(
            svc,
            "pty-spawn",
            {
                "cwd": str(tmp_path),
                "cols": 80,
                "rows": 24,
                "command": _sh(f"echo rpc-hello; {SLEEP}"),
            },
        )
        assert spawn is not None and spawn["attachable"] is True
        pty_id = spawn["pty_id"]
        assert collector.wait_for(b"rpc-hello")

        attach = handle_pty_rpc(svc, "pty-attach", {"pty_id": pty_id})
        assert attach is not None
        assert b"rpc-hello" in base64.b64decode(attach["data"])
        assert attach["offset"] == len(collector.output)
        assert attach["ordered_input"] is True

        listing = handle_pty_rpc(svc, "pty-list", {})
        assert listing is not None
        assert [p["pty_id"] for p in listing["ptys"]] == [pty_id]

        missing = handle_pty_rpc(svc, "pty-attach", {"pty_id": "nope"})
        assert missing is not None and "unknown pty_id" in missing["error"]
    finally:
        svc.shutdown()


def test_attach_since_returns_only_what_the_client_lacks(
    collector: _Collector, tmp_path: Path
) -> None:
    svc = TerminalService(
        on_output=collector.on_output, on_exit=collector.on_exit, scrollback_bytes=64
    )
    try:
        pty_id = svc.spawn(
            cwd=str(tmp_path),
            cols=80,
            rows=24,
            command=_sh(f"printf 'abcdefghij'; {SLEEP}"),
        )
        assert collector.wait_for(b"abcdefghij")
        end = len(collector.output)

        tail = svc.attach(pty_id, since=end - 3)
        assert (tail.start, tail.data, tail.offset) == (end - 3, b"hij", end)
        assert svc.attach(pty_id, since=end + 5).data == b""
    finally:
        svc.shutdown()


def test_attach_since_a_dropped_offset_starts_at_the_oldest_byte(
    collector: _Collector, tmp_path: Path
) -> None:
    svc = TerminalService(
        on_output=collector.on_output, on_exit=collector.on_exit, scrollback_bytes=64
    )
    try:
        pty_id = svc.spawn(
            cwd=str(tmp_path),
            cols=80,
            rows=24,
            command=_sh(
                f"i=0; while [ $i -lt 40 ]; do i=$((i+1)); echo line-$i; done; {SLEEP}"
            ),
        )
        assert collector.wait_for(b"line-40")
        end = len(collector.output)
        tail = svc.attach(pty_id, since=0)
        assert tail.start == end - 64
        assert tail.data == bytes(collector.output[-64:])
    finally:
        svc.shutdown()


def test_rpc_heartbeat_says_which_ptys_this_daemon_follows_and_attach_resumes(
    collector: _Collector, tmp_path: Path
) -> None:
    svc = TerminalService(on_output=collector.on_output, on_exit=collector.on_exit)
    try:
        spawn = handle_pty_rpc(
            svc,
            "pty-spawn",
            {
                "cwd": str(tmp_path),
                "cols": 80,
                "rows": 24,
                "command": _sh(f"echo hi; {SLEEP}"),
            },
        )
        assert spawn is not None
        pty_id = spawn["pty_id"]
        assert collector.wait_for(b"hi")

        beat = handle_pty_rpc(svc, "pty-heartbeat", {"pty_ids": [pty_id, "gone"]})
        assert beat == {"renewed": [pty_id], "following": [pty_id]}

        resumed = handle_pty_rpc(svc, "pty-attach", {"pty_id": pty_id, "since": 1})
        assert resumed is not None
        assert resumed["start"] == 1
        assert base64.b64decode(resumed["data"]) == bytes(collector.output[1:])

        bad = handle_pty_rpc(svc, "pty-attach", {"pty_id": pty_id, "since": -1})
        assert bad is not None and "since" in bad["error"]
    finally:
        svc.shutdown()
