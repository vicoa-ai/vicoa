"""Client/CLI version telemetry (websocket-migration plan §4 Phase 0 item 6).

The WebSocket migration retires SSE endpoints behind version-share gates:
Wave A needs the new web/app build at ≥95%, Wave B needs the SSE-protocol
daemon share <1%. To measure that, every request is tagged with a version
header and counted here.

Attribution is by Fly process, not header inspection: `backend` serves
vicoa-web / vicoa-app (so its requests carry `X-Client-Version`) and `server`
serves the CLI wrappers and machine daemons (`X-CLI-Version`). Each process
mounts `VersionTelemetryMiddleware` with the header name for its own channel.

A request with no version header is an un-upgraded client: it is counted under
the `PRE_TELEMETRY` bucket, never dropped — otherwise the retirement gates
would read optimistically while old clients are still live.
"""

import logging
import os
import sysconfig
import threading
import time
from collections import OrderedDict, defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from sentry_sdk.types import Event, Hint
from starlette.types import ASGIApp, Receive, Scope, Send

PRE_TELEMETRY = "pre-telemetry"
OTHER = "other"

# uvicorn logs this at ERROR on logger "uvicorn.error" once per streaming
# response (an SSE generator or an MCP EventSourceResponse) that returns without
# emitting its terminal body frame while uvicorn has not yet flagged the socket
# as disconnected — the benign teardown of a text/event-stream when a client
# reconnect loop or a graceful shutdown cancels the generator before its final
# frame. uvicorn emits it *after* the ASGI app returns, so the event has no
# request scope: no transaction, no culprit, 0 users. It is harmless but very
# loud (Sentry FLASK-7 logged 15k+ of these, all on the streaming server). The
# string lives only in uvicorn's HTTP protocol impls — despite the breadcrumbs,
# it is never a WebSocket error.
_ASGI_INCOMPLETE_RESPONSE = "ASGI callable returned without completing response"


def drop_known_uvicorn_noise(event: Event, hint: Hint) -> Event | None:
    """Sentry ``before_send`` hook: discard the benign ASGI-incomplete-response
    uvicorn warning (FLASK-7) by returning ``None``; pass everything else through.

    Scoped to the exact ``uvicorn.error`` message so real failures — including
    uvicorn's *other* ASGI errors such as "Exception in ASGI application" — still
    report. The fly log line is untouched, so a genuine incomplete response on a
    real endpoint stays visible in logs even though it no longer pages Sentry.
    """
    if event.get("logger") == "uvicorn.error":
        logentry = event.get("logentry") or {}
        message = (
            logentry.get("formatted")
            or logentry.get("message")
            or event.get("message")
            or ""
        )
        if isinstance(message, str) and _ASGI_INCOMPLETE_RESPONSE in message:
            return None
    return event


RepeatKey = tuple[str, ...]

_LIBRARY_DIRS = tuple(
    os.path.join(path, "")
    for path in {
        sysconfig.get_path(name)
        for name in ("stdlib", "platstdlib", "purelib", "platlib")
    }
    if path
)


def _innermost_own_frame(frames: list[dict[str, Any]]) -> dict[str, Any]:
    # sentry_sdk marks in-app by project-root prefix (the cwd by default): a
    # symlinked or different cwd leaves our frames unmarked, and exec-generated
    # `<string>` code (SQLAlchemy's session methods) is marked, so skip `<...>`
    # files and count unmarked frames outside the library dirs.
    for frame in reversed(frames):
        if str(frame.get("filename") or "").startswith("<"):
            continue
        in_app = frame.get("in_app")
        if in_app is True:
            return frame
        path = str(frame.get("abs_path") or "")
        if in_app is None and not path.startswith(_LIBRARY_DIRS):
            return frame
    return frames[-1] if frames else {}


def repeat_key(event: Event, hint: Hint) -> RepeatKey | None:
    """What makes two Sentry events "the same error" for `RepeatCap`: an
    exception's type and innermost frame of our own code, a logged error's
    call site and `%s` template. Never the message text, which carries ids.
    """
    values = (event.get("exception") or {}).get("values") or []
    if values:
        raised = values[-1]
        frame = _innermost_own_frame(
            (raised.get("stacktrace") or {}).get("frames") or []
        )
        return (
            "exception",
            str(raised.get("module") or ""),
            str(raised.get("type") or ""),
            str(frame.get("abs_path") or frame.get("filename") or ""),
            str(frame.get("function") or ""),
            str(frame.get("lineno") or ""),
        )
    record = hint.get("log_record")
    if isinstance(record, logging.LogRecord):
        template = str(record.msg) if record.args else ""
        return ("log", record.name, record.pathname, str(record.lineno), template)
    logentry = event.get("logentry") or {}
    message = logentry.get("message") or event.get("message")
    if message:
        return ("message", str(event.get("logger") or ""), str(message))
    return None


@dataclass
class _Window:
    start: float
    sent: int


class RepeatCap:
    """Sends the first `max_events` of each error per window and drops the
    rest, so one error in a loop cannot use up the project's event quota.

    Counts are per process and bounded to `max_keys` errors; the oldest is
    forgotten first.
    """

    # Five an hour keeps a repeating error's last-seen time current while one
    # error sends at most 120 events a day from a process.
    MAX_EVENTS = 5
    WINDOW_SECONDS = 3600.0
    MAX_KEYS = 1000

    def __init__(
        self,
        max_events: int = MAX_EVENTS,
        window_seconds: float = WINDOW_SECONDS,
        max_keys: int = MAX_KEYS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.max_events = max_events
        self.window_seconds = window_seconds
        self.max_keys = max_keys
        self._clock = clock
        self._lock = threading.Lock()
        self._windows: OrderedDict[RepeatKey, _Window] = OrderedDict()

    def __call__(self, event: Event, hint: Hint) -> Event | None:
        # sentry_sdk drops an event whose before_send raises, so an event this
        # can't key is sent rather than lost.
        try:
            key = repeat_key(event, hint)
        except Exception:
            return event
        if key is None:
            return event
        now = self._clock()
        with self._lock:
            window = self._windows.get(key)
            if window is None or now - window.start >= self.window_seconds:
                self._windows[key] = _Window(start=now, sent=1)
                self._windows.move_to_end(key)
                while len(self._windows) > self.max_keys:
                    self._windows.popitem(last=False)
                return event
            if window.sent >= self.max_events:
                return None
            window.sent += 1
            return event


repeat_cap = RepeatCap()


def sentry_before_send(event: Event, hint: Hint) -> Event | None:
    if drop_known_uvicorn_noise(event, hint) is None:
        return None
    return repeat_cap(event, hint)


class VersionTelemetry:
    """In-memory histogram of observed client/CLI versions for one process."""

    # The version header is attacker-controlled, so the histogram is bounded:
    # once this many distinct versions are tracked, further new values collapse
    # into the OTHER bucket. Real deployments have a handful of live versions,
    # so this never trips in normal operation.
    MAX_BUCKETS = 100

    def __init__(self) -> None:
        self._counts: dict[str, int] = defaultdict(int)

    def observe(self, version: str | None) -> None:
        """Count one request; a missing version falls in the PRE_TELEMETRY bucket."""
        key = version or PRE_TELEMETRY
        if key not in self._counts and len(self._counts) >= self.MAX_BUCKETS:
            key = OTHER
        self._counts[key] += 1

    def snapshot(self) -> dict[str, int]:
        """A copy of the version → request-count histogram."""
        return dict(self._counts)


class VersionTelemetryMiddleware:
    """ASGI middleware that records the version header of every request."""

    def __init__(
        self, app: ASGIApp, telemetry: VersionTelemetry, header_name: str
    ) -> None:
        self.app = app
        self._telemetry = telemetry
        self._header = header_name.lower().encode("latin-1")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket"):
            version: str | None = None
            for name, value in scope.get("headers", []):
                if name == self._header:
                    version = value.decode("latin-1").strip() or None
                    break
            self._telemetry.observe(version)
        await self.app(scope, receive, send)


# Process-wide singleton. `backend` and `server` are separate processes, so
# each gets its own per-process histogram — which is exactly the design (a
# future read endpoint imports this instance to expose the snapshot).
version_telemetry = VersionTelemetry()
