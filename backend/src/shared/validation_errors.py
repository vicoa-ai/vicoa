"""A 422 that can always be sent, shared by both apps.

FastAPI's own handler for a refused request echoes the refused input in the
body. When that input holds a lone surrogate (a field with a length limit
refuses one), encoding the body as UTF-8 fails and the refusal ends as a 500,
which clients retry. This handler sends the same body with each lone surrogate
and NUL replaced (`protocol.storable_text`).
"""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from protocol.storable_text import replace_unstorable


def _sendable(value: Any) -> Any:
    if isinstance(value, str):
        return replace_unstorable(value)
    if isinstance(value, dict):
        return {_sendable(key): _sendable(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_sendable(item) for item in value]
    return value


def install_validation_error_handler(app: FastAPI) -> None:
    @app.exception_handler(RequestValidationError)
    async def _on_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        del request
        return JSONResponse(
            status_code=422,
            content={"detail": _sendable(jsonable_encoder(exc.errors()))},
        )
