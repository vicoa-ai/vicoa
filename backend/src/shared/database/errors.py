"""Helpers for classifying database-layer errors.

Two kinds of failure surface as 503 with `Retry-After`, so daemon clients retry
naturally instead of getting 500s that pollute Sentry and look like real bugs:
a transient psycopg2 disconnect (Fly's flycast TCP proxy resetting backhauls),
and a database that can't be reached at all (stopped, restarting, or not
answering within the connect timeout).
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable

from psycopg2 import OperationalError as Psycopg2OperationalError
from sqlalchemy.exc import DBAPIError
from sqlalchemy.exc import OperationalError as SAOperationalError

# Substrings we treat as transient transport-layer disconnects.
# Kept narrow on purpose: we don't want to swallow real connection-refused
# or authentication errors.
_DISCONNECT_SUBSTRINGS: tuple[str, ...] = (
    "server closed the connection",
    "connection reset",
    "could not receive data",
    "no connection to the server",
    "terminating connection due to administrator command",
    "ssl connection has been closed",
)


def is_db_disconnect(exc: BaseException) -> bool:
    """True if `exc` is a transient psycopg2 transport-layer disconnect.

    Matches both SQLAlchemy's wrapped form (OperationalError with
    `connection_invalidated`) and the underlying psycopg2 OperationalError
    by message-substring. Safe to call on any exception.
    """
    if isinstance(exc, DBAPIError) and getattr(exc, "connection_invalidated", False):
        return True

    inner = getattr(exc, "orig", exc)
    if isinstance(inner, Psycopg2OperationalError):
        msg = str(inner).lower()
        return any(s in msg for s in _DISCONNECT_SUBSTRINGS)

    if isinstance(exc, SAOperationalError):
        msg = str(exc).lower()
        return any(s in msg for s in _DISCONNECT_SUBSTRINGS)

    return False


# Substrings of the errors a new connection gets when the database can't be
# reached: nothing listens on the port or socket, libpq's `connect_timeout`
# runs out, or the server is up but not taking connections. A wrong password
# or a missing database or role are not in it: those are configuration errors
# and keep their 500.
_UNREACHABLE_SUBSTRINGS: tuple[str, ...] = (
    "connection refused",
    "is the server running",
    "timeout expired",
    "the database system is starting up",
    "the database system is shutting down",
    "the database system is in recovery mode",
    "the database system is not yet accepting connections",
    "the database system is not accepting connections",
)


# Retry-After for an unreachable database (a dropped connection sends 1). The
# SDK client's urllib3 sleeps this long between its retries on a 503; 5 keeps
# its six tries over about 25 s, close to the 30 s its own backoff gives a 500.
UNREACHABLE_RETRY_AFTER_SECONDS = 5


def is_db_unreachable(exc: BaseException) -> bool:
    """True if `exc` is a connect that failed because the database can't be
    reached (see `_UNREACHABLE_SUBSTRINGS`). Safe to call on any exception."""
    inner = getattr(exc, "orig", exc)
    if isinstance(inner, Psycopg2OperationalError):
        msg = str(inner).lower()
    elif isinstance(exc, SAOperationalError):
        msg = str(exc).lower()
    else:
        return False
    return any(s in msg for s in _UNREACHABLE_SUBSTRINGS)


class UnreachableLog:
    """Logs an unreachable database once per outage instead of once per request.

    The first failure after `quiet_spell` seconds without one is logged at
    error level, so an outage reaches Sentry once. While failures go on, at
    most one warning per `interval` seconds, with the number of requests
    answered 503 since the previous record. One instance per process.
    """

    def __init__(
        self,
        logger: logging.Logger,
        *,
        interval: float = 60.0,
        quiet_spell: float = 300.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._logger = logger
        self._interval = interval
        self._quiet_spell = quiet_spell
        self._clock = clock
        self._lock = threading.Lock()
        self._last_failure: float | None = None
        self._last_record = 0.0
        self._unlogged = 0

    def record(self, where: str, exc: BaseException) -> None:
        """Count one request answered 503 at `where` ("GET /path") because of
        `exc`, and log it if it opens an outage or the interval has passed."""
        now = self._clock()
        with self._lock:
            opens_outage = (
                self._last_failure is None
                or now - self._last_failure >= self._quiet_spell
            )
            self._last_failure = now
            if not opens_outage and now - self._last_record < self._interval:
                self._unlogged += 1
                return
            count, since = self._unlogged + 1, now - self._last_record
            self._last_record = now
            self._unlogged = 0

        message = str(getattr(exc, "orig", exc)).strip()[:200]
        if opens_outage:
            self._logger.error("Database unreachable, %s -> 503: %s", where, message)
        else:
            self._logger.warning(
                "Database still unreachable: %d requests answered 503 in the last "
                "%.0fs, latest %s: %s",
                count,
                since,
                where,
                message,
            )


unreachable_log = UnreachableLog(logging.getLogger(__name__))
