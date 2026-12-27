"""Read-only agent-instance API for the agent-facing server.

The human dashboard (``backend`` process, Supabase JWT) owns the rich
instance/message reads. This module exposes the same reads to CLI agents, which
authenticate against *this* server with their RS256 API-key JWT
(``get_current_user_id``). The business logic is reused verbatim from
``backend.db.queries`` — the same servers→backend reuse precedent as
``tasks.py`` (and ``routers.py`` importing ``backend.db.queries``) — so the
agent-facing and human-facing instance surfaces can never drift.

Scope is the caller's own sessions (``scope="me"``): an agent acting for a user
lists and reads that user's sessions, exactly as ``vicoa session ls`` /
``vicoa session get`` need. Sharing/teams stay a web concern.

Read-only by design. Instance mutation (rename, delete, status) stays on the
human API and the existing ``routers.py`` write paths; these endpoints only
add the *list* and *messages* reads the CLI was missing (the single-instance
GET already lives in ``routers.py``). Kept in its own file to avoid bloating
``routers.py``.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from servers.started_sessions import last_agent_messages, started_sessions
from shared.database.enums import AgentStatus
from shared.database.models import AgentInstance
from shared.database.session import get_db
from shared.websocket.envelope import build_instance_update

# Reused human-facing query layer + DTOs. See module docstring for why this
# servers→backend import is deliberate rather than a duplicate implementation.
from backend.db import get_all_agent_instances, get_instance_messages
from backend.models import MessageResponse, PaginatedAgentInstanceResponse

from .auth import get_current_user_id

instance_router = APIRouter(tags=["instances"])


def _as_utc(value: datetime | None) -> datetime | None:
    """An aware UTC datetime (naive input is taken as UTC), or ``None``."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _user_uuid(user_id: str) -> UUID:
    """Coerce the token's ``sub`` (a string) to the UUID the queries expect."""
    try:
        return UUID(user_id)
    except (ValueError, TypeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token subject is not a valid user id",
        ) from exc


@instance_router.get("/agent-instances", response_model=PaginatedAgentInstanceResponse)
def list_agent_instances_endpoint(
    user_id: Annotated[str, Depends(get_current_user_id)],
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    active_only: bool = Query(default=False),
    rate_limited_only: bool = Query(default=False),
    caller_instance_id: str | None = Query(default=None),
    since: datetime | None = Query(default=None),
    until: datetime | None = Query(default=None),
    started_by: UUID | None = Query(default=None),
    db: Session = Depends(get_db),
) -> PaginatedAgentInstanceResponse:
    """List the caller's agent sessions, newest first.

    Unlike ``vicoa ls`` (agent processes running on the caller's machine) this
    reads the backend, so it spans every machine, cloud/mobile-started sessions,
    and finished ones. ``active_only`` drops closed sessions;
    ``rate_limited_only`` keeps just the sessions a time-window rate limit is
    currently blocking (what the auto-continue automation queries).
    ``caller_instance_id`` (the CLI fills it from ``VICOA_AGENT_INSTANCE_ID``)
    lets the rate-limit sweep exclude the *calling automation's own* sessions so
    it can't flag-and-continue its own runs; taken as a free-form string so a
    non-UUID session id can never 422 the list.

    ``since`` / ``until`` (ISO-8601; an offset or ``Z`` is honoured, naive means
    UTC) keep sessions whose ``started_at`` falls in ``[since, until)`` — the
    window ``vicoa session ls --since/--until`` sends. ``total`` counts the
    window, so a page can be smaller than ``limit`` without ``has_more``.

    ``started_by`` keeps the sessions that session started itself, archived ones
    included.
    """
    # Normalise before comparing: pydantic hands back aware *or* naive values
    # depending on what the client sent, and Python refuses to order the two.
    since = _as_utc(since)
    until = _as_utc(until)
    if since is not None and until is not None and since > until:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="`since` must not be later than `until`",
        )
    instances, total = get_all_agent_instances(
        db,
        _user_uuid(user_id),
        limit=limit,
        offset=offset,
        scope="me",
        active_only=active_only,
        rate_limited_only=rate_limited_only,
        caller_instance_id=caller_instance_id,
        started_after=since,
        started_before=until,
        started_by=started_by,
    )
    return PaginatedAgentInstanceResponse(
        items=instances,
        total=total,
        limit=limit,
        offset=offset,
        has_more=offset + len(instances) < total,
    )


class StartedSessionMessage(BaseModel):
    id: str
    content: str
    created_at: datetime
    requires_user_input: bool
    message_metadata: dict | None


class StartedSessionResponse(BaseModel):
    """A session started by the one asked about, and what that one is owed."""

    row: dict = Field(
        ...,
        description="The session as `instance-update` frames carry it, with `live_state`.",
    )
    awaited: bool = Field(
        ...,
        description=(
            "The starter wrote to it and has neither heard back nor been told "
            "that its turn ended."
        ),
    )
    asked_at: datetime | None
    last_agent_message: StartedSessionMessage | None


@instance_router.get(
    "/agent-instances/{instance_id}/started-sessions",
    response_model=list[StartedSessionResponse],
)
def list_started_sessions_endpoint(
    instance_id: UUID,
    user_id: Annotated[str, Depends(get_current_user_id)],
    db: Session = Depends(get_db),
) -> list[StartedSessionResponse]:
    """The sessions this one started, newest first. Its runner reads them when its
    socket connects and follows live frames from there."""
    starter = (
        db.query(AgentInstance)
        .filter(
            AgentInstance.id == instance_id,
            AgentInstance.user_id == _user_uuid(user_id),
            AgentInstance.status != AgentStatus.DELETED,
        )
        .first()
    )
    if starter is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Agent instance not found",
        )
    sessions = started_sessions(db, starter)
    last_messages = last_agent_messages(db, [item.session.id for item in sessions])
    return [
        StartedSessionResponse(
            row=build_instance_update(
                started.session, live_state=started.live_state.value
            )["body"],
            awaited=started.is_awaited,
            asked_at=_as_utc(started.asked_at),
            last_agent_message=(
                StartedSessionMessage(
                    id=str(message.id),
                    content=message.content,
                    created_at=message.created_at.replace(tzinfo=timezone.utc),
                    requires_user_input=message.requires_user_input,
                    message_metadata=message.message_metadata,
                )
                if (message := last_messages.get(started.session.id)) is not None
                else None
            ),
        )
        for started in sessions
    ]


@instance_router.get(
    "/agent-instances/{instance_id}/messages",
    response_model=list[MessageResponse],
)
def list_instance_messages_endpoint(
    instance_id: UUID,
    user_id: Annotated[str, Depends(get_current_user_id)],
    limit: int = Query(default=50, ge=1, le=500),
    before_message_id: UUID | None = None,
    db: Session = Depends(get_db),
) -> list[MessageResponse]:
    """Return one page of a session's transcript, oldest-first.

    Cursor-paginated exactly like the human API: the newest ``limit`` messages
    by default; pass ``before_message_id`` (the oldest id you already hold) to
    walk further back. 404 when the session is missing or not the caller's.
    """
    messages = get_instance_messages(
        db,
        instance_id,
        _user_uuid(user_id),
        limit=limit,
        before_message_id=before_message_id,
    )
    if messages is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Agent instance not found",
        )
    return messages
