from __future__ import annotations

import logging
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
import sentry_sdk
from sentry_sdk.envelope import Envelope
from sentry_sdk.transport import Transport

from shared import telemetry

_BACKEND_DIR = Path(__file__).resolve().parents[1]
_CAP = telemetry.RepeatCap.MAX_EVENTS

logger = logging.getLogger("tests.sentry_repeat_cap")


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class _MemoryTransport(Transport):
    def __init__(self, options: dict[str, Any] | None = None) -> None:
        super().__init__(options)
        self.events: list[dict[str, Any]] = []

    def capture_envelope(self, envelope: Envelope) -> None:
        event = envelope.get_event()
        if event is not None:
            self.events.append(dict(event))


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> _Clock:
    fake = _Clock()
    monkeypatch.setattr(telemetry, "repeat_cap", telemetry.RepeatCap(clock=fake))
    return fake


@pytest.fixture
def sent(clock: _Clock) -> Iterator[list[dict[str, Any]]]:
    transport = _MemoryTransport()
    previous = sentry_sdk.get_client()
    sentry_sdk.init(
        dsn="http://public@localhost:9/1",
        transport=transport,
        before_send=telemetry.sentry_before_send,
        project_root=str(_BACKEND_DIR),
    )
    try:
        yield transport.events
    finally:
        sentry_sdk.get_client().close()
        sentry_sdk.get_global_scope().set_client(previous)


def _raise_with_id(item_id: int) -> None:
    raise ValueError(f"no row for {item_id}")


def _raise_other() -> None:
    raise KeyError("missing")


def _capture(fn: Callable[..., None], *args: object) -> None:
    try:
        fn(*args)
    except Exception as exc:
        sentry_sdk.capture_exception(exc)


def test_one_exception_in_a_loop_sends_only_the_cap(
    sent: list[dict[str, Any]],
) -> None:
    for item_id in range(100):
        _capture(_raise_with_id, item_id)

    assert len(sent) == _CAP


def test_a_different_exception_still_sends_after_the_cap(
    sent: list[dict[str, Any]],
) -> None:
    for item_id in range(100):
        _capture(_raise_with_id, item_id)
    _capture(_raise_other)

    assert len(sent) == _CAP + 1
    assert sent[-1]["exception"]["values"][-1]["type"] == "KeyError"


def test_the_window_reopens(clock: _Clock, sent: list[dict[str, Any]]) -> None:
    for item_id in range(100):
        _capture(_raise_with_id, item_id)
    clock.now += telemetry.RepeatCap.WINDOW_SECONDS
    _capture(_raise_with_id, 100)

    assert len(sent) == _CAP + 1


def test_logged_errors_with_ids_send_only_the_cap(
    sent: list[dict[str, Any]],
) -> None:
    for item_id in range(100):
        logger.error("sync failed for %s", item_id)
    for item_id in range(100):
        logger.error(f"sync failed for {item_id}")

    assert len(sent) == 2 * _CAP


def test_the_uvicorn_streaming_teardown_line_is_still_dropped(
    sent: list[dict[str, Any]],
) -> None:
    logging.getLogger("uvicorn.error").error(
        "ASGI callable returned without completing response."
    )

    assert sent == []
