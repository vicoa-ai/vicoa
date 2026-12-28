"""Switching a session's agent between two turns (agent-facing, owner-only).

The protocol is described in ``protocol/agent_switch.py``.
"""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from protocol.agent_switch import SwitchState
from servers.agent_switch import (
    SwitchNotFound,
    SwitchOver,
    switch_agent,
    take_over_blocking,
)

from .auth import get_current_user_id

agent_switch_router = APIRouter(tags=["agent-switch"])


class SwitchAgentRequest(BaseModel):
    message_id: UUID = Field(
        description="The user message that asks for another agent, its turn having come"
    )


class SwitchAgentResponse(BaseModel):
    state: SwitchState = Field(
        description=(
            "`starting`: ask again. `done`: the session is the other agent's, stop "
            "without ending it. `failed`: the chat says why, carry on without the "
            "message"
        )
    )


class TakeOverRequest(BaseModel):
    token: str = Field(description="As given to the runner when it was launched")
    agent_type: str = Field(min_length=1)
    session_config: dict[str, Any]
    remembers: bool = Field(
        default=False,
        description="The agent restored the conversation it had in this session",
    )


class TakeOverResponse(BaseModel):
    history: str | None = Field(
        description="What was said in the chat, to put before the first prompt"
    )
    messages: list[dict[str, Any]] = Field(
        description="`new-message` bodies to answer, in order"
    )


@agent_switch_router.post(
    "/agent-instances/{instance_id}/switch-agent", response_model=SwitchAgentResponse
)
async def switch_agent_endpoint(
    instance_id: UUID,
    request: SwitchAgentRequest,
    user_id: Annotated[str, Depends(get_current_user_id)],
) -> SwitchAgentResponse:
    try:
        state = await switch_agent(
            user_id=UUID(user_id),
            session_id=instance_id,
            message_id=request.message_id,
        )
    except SwitchNotFound as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"{exc} not found"
        ) from exc
    return SwitchAgentResponse(state=state)


@agent_switch_router.post(
    "/agent-instances/{instance_id}/take-over", response_model=TakeOverResponse
)
def take_over_endpoint(
    instance_id: UUID,
    request: TakeOverRequest,
    user_id: Annotated[str, Depends(get_current_user_id)],
) -> TakeOverResponse:
    try:
        taken_over = take_over_blocking(
            user_id=UUID(user_id),
            session_id=instance_id,
            token=request.token,
            agent_type=request.agent_type,
            session_config=request.session_config,
            remembers=request.remembers,
        )
    except SwitchNotFound as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"{exc} not found"
        ) from exc
    except SwitchOver as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This switch is over: it failed, or the session was closed",
        ) from exc
    return TakeOverResponse(history=taken_over.history, messages=taken_over.messages)
