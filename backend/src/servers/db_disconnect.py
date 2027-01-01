"""Exception handler for a database disconnect, or a database that can't be
reached, on the agent-facing server.

Lives in its own module, like `shared/auth/user_fk.py`, so a test can drive it
without importing `servers.app` (which needs the JWT keys at import time). The
wiring is in `servers/app.py`.
"""

from __future__ import annotations

import logging

from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError as SAOperationalError
from starlette.requests import HTTPConnection
from starlette.websockets import WebSocket

from servers.api.ws_handler import close_for_db_disconnect
from shared.database.errors import (
    UNREACHABLE_RETRY_AFTER_SECONDS,
    is_db_disconnect,
    is_db_unreachable,
    unreachable_log,
)

logger = logging.getLogger(__name__)


async def on_db_disconnect(
    conn: HTTPConnection, exc: SAOperationalError
) -> JSONResponse | None:
    """Turn a transient flycast disconnect, or a database that can't be
    reached, into an answer the client retries.

    HTTP: 503 + Retry-After. Daemon clients (CLI wrappers, machine heartbeats)
    retry on 503 naturally, and disconnect-class errors stop polluting Sentry
    as 500s during flycast proxy resets. An unreachable database fails every
    request for as long as it is down, so it is logged through
    `unreachable_log` (once per outage, then a count a minute), not per request.

    WebSocket: Starlette hands this handler the `WebSocket` (it has no
    `.method`) and awaits whatever the handler returns as an ASGI response, so a
    JSON response is wrong here. Close with "try again later" instead and
    return None.

    Anything else (a wrong password, a missing database) is re-raised, so the
    generic 500 handler (HTTP) or the server's own error report (WebSocket)
    still sees it.
    """
    is_ws = isinstance(conn, WebSocket)
    where = f"{'WS' if is_ws else conn.scope.get('method')} {conn.url.path}"
    if is_db_disconnect(exc):
        inner = getattr(exc, "orig", exc)
        logger.warning(
            "DB disconnect on %s -> %s: %s",
            where,
            "close 1013" if is_ws else "503",
            str(inner)[:200],
        )
        retry_after = 1
    elif is_db_unreachable(exc):
        unreachable_log.record(where, exc)
        retry_after = UNREACHABLE_RETRY_AFTER_SECONDS
    else:
        raise exc

    if is_ws:
        await close_for_db_disconnect(conn)
        return None
    return JSONResponse(
        status_code=503,
        headers={"Retry-After": str(retry_after)},
        content={"detail": "Service temporarily unavailable. Please try again."},
    )
