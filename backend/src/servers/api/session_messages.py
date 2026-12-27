"""Messages between two of the caller's sessions (agent-facing, owner-only)."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status

from servers.session_messages import (
    PromptClosed,
    SessionNotFound,
    send_session_message,
)

from .auth import get_current_user_id
from .models import SessionMessageRequest, SessionMessageResponse

session_message_router = APIRouter(tags=["session-messages"])


@session_message_router.post(
    "/agent-instances/{instance_id}/session-messages",
    response_model=SessionMessageResponse,
)
async def send_session_message_endpoint(
    instance_id: UUID,
    request: SessionMessageRequest,
    user_id: Annotated[str, Depends(get_current_user_id)],
) -> SessionMessageResponse:
    """Send a message from ``from_session_id`` to this session.

    An agent key is per user, so ``from_session_id`` says which of the user's
    sessions wrote it, not proof of which one is calling.
    """
    if request.from_session_id == instance_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A session can't send a message to itself",
        )
    try:
        delivery = await send_session_message(
            user_id=UUID(user_id),
            target_id=instance_id,
            from_session_id=request.from_session_id,
            content=request.content,
            event_key=request.event_key,
            session_event=request.session_event,
            event_detail=request.event_detail,
            answers=request.answers,
        )
    except SessionNotFound as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Session {exc} not found",
        ) from exc
    except PromptClosed as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "That prompt is no longer open: it was answered already, or "
                "the session stopped waiting on it"
            ),
        ) from exc
    return SessionMessageResponse(
        message_id=delivery.message_id,
        status=delivery.status,
        detail=delivery.detail,
        open_prompt_id=delivery.open_prompt_id,
    )
