"""A failed machine heartbeat is retried with a backoff, not every second.

Both heartbeat loops tick once a second and send when ``_heartbeat_due()``.
``send_heartbeat`` used to record the time only after a success, so once the
server started failing every tick was due again: one request a second, at a
server that was trying to recover. Now a failure waits 5 s, then 10, 20 and so
on, capped at the configured interval; a success brings back the normal
cadence, at the interval the server asks for.

No network: ``session.post`` is replaced, and the module's clock is a fake one
the test moves forward a second per loop tick.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
import requests

from vicoa import machine_daemon
from vicoa.machine_daemon import MachineDaemon


class _Clock:
    def __init__(self, start: float) -> None:
        self.now = start

    def time(self) -> float:
        return self.now


class _Resp:
    def __init__(self, status_code: int, body: dict | None = None) -> None:
        self.status_code = status_code
        self._body = body or {}
        self.text = ""

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}")

    def json(self) -> dict:
        return self._body


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> _Clock:
    fake = _Clock(start=1_000_000.0)
    monkeypatch.setattr(machine_daemon, "time", SimpleNamespace(time=fake.time))
    return fake


@pytest.fixture
def daemon() -> MachineDaemon:
    d = MachineDaemon(api_key="test-key", base_url="http://localhost:0")
    d.machine_id = "mac-1"
    return d


def _run_loop(daemon: MachineDaemon, clock: _Clock, seconds: int) -> list[float]:
    """Drive the loops' rule (a check each second) and return the offsets, from
    the start, at which a heartbeat went out."""
    start = clock.now
    sent: list[float] = []
    real_post = daemon.session.post

    def counting_post(*args, **kwargs):
        sent.append(clock.now - start)
        return real_post(*args, **kwargs)

    daemon.session.post = counting_post  # type: ignore[method-assign]
    for second in range(seconds + 1):
        clock.now = start + second
        if daemon._heartbeat_due():
            daemon.send_heartbeat()
    return sent


def _refused(*_args, **_kwargs):
    raise requests.ConnectionError("connection refused")


@pytest.mark.parametrize(
    "failing_post",
    [
        pytest.param(_refused, id="request-exception"),
        pytest.param(lambda *a, **k: _Resp(503), id="503"),
    ],
)
def test_a_server_that_keeps_failing_gets_a_backoff_not_a_request_a_second(
    daemon: MachineDaemon, clock: _Clock, failing_post
) -> None:
    """Pre-fix: 121 heartbeats in 120 s (one per tick)."""
    daemon.session.post = failing_post  # type: ignore[method-assign]

    sent = _run_loop(daemon, clock, seconds=120)

    assert sent == [0, 5, 15, 35, 65, 95]


def test_after_a_success_the_next_heartbeat_waits_the_interval_the_server_gave(
    daemon: MachineDaemon, clock: _Clock
) -> None:
    answers = iter([_refused, _refused, _refused])

    def post(*args, **kwargs):
        step = next(answers, None)
        if step is not None:
            return step()
        return _Resp(200, {"next_interval_seconds": 120})

    daemon.session.post = post  # type: ignore[method-assign]

    sent = _run_loop(daemon, clock, seconds=400)

    # Three failures (0, 5, 15), the success at 35, then the server's 120 s.
    assert sent == [0, 5, 15, 35, 155, 275, 395]


def test_a_failure_after_a_success_starts_the_backoff_again(
    daemon: MachineDaemon, clock: _Clock
) -> None:
    answers = iter(["fail", "fail", "ok", "fail", "fail"])

    def post(*args, **kwargs):
        if next(answers, "ok") == "fail":
            _refused()
        return _Resp(200)

    daemon.session.post = post  # type: ignore[method-assign]

    sent = _run_loop(daemon, clock, seconds=100)

    # fail 0, fail 5, ok 15, then the configured 30 s: fail 45, fail 50 (5 s
    # again, not 20), ok 60, then every 30 s.
    assert sent == [0, 5, 15, 45, 50, 60, 90]


def test_a_very_long_outage_keeps_the_retry_at_the_configured_interval(
    daemon: MachineDaemon, clock: _Clock
) -> None:
    daemon.session.post = _refused  # type: ignore[method-assign]

    for _ in range(2_000):
        daemon.send_heartbeat()

    assert daemon._heartbeat_interval_next == daemon.heartbeat_interval
