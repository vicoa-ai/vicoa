"""An agent's memory and its chat, for the agent itself (`vicoa agent …`).

Addressed by the session the agent runs in, which is what an agent knows about
itself (`$VICOA_AGENT_INSTANCE_ID`), or by the agent's id, for a person at a
terminal. The caller's own sessions and own agents only.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from backend.db import agent_profile_queries
from servers.agent_chats import (
    AgentChatRefused,
    SessionAgent,
    agent_of_session,
    check_may_remember,
    post_report,
    save_memory_change,
)
from servers.shared.notification_utils import send_message_notifications
from shared.database import agent_memory
from shared.database.agent_memory import MemoryAuthor, MemoryChange, StaleMemoryEdit
from shared.database.agent_profile_models import AgentProfile
from shared.database.session import SessionLocal, get_db
from shared.memory_document import MemoryFull, MemoryLineRefused
from shared.stored_text import StoredText

from .agent_profiles import _user_uuid
from .auth import get_current_user_id

agent_memory_router = APIRouter(tags=["agent-memory"])


class AgentMemoryBody(BaseModel):
    agent_name: str
    content: str
    revision: int
    #: The line that was added or dropped.
    line: str | None = None
    #: False when there was nothing to change.
    changed: bool = True


class RememberRequest(BaseModel):
    note: StoredText = Field(min_length=1)
    section: StoredText | None = Field(default=None, max_length=80)


class ForgetRequest(BaseModel):
    note: StoredText = Field(min_length=1)


class RewriteRequest(BaseModel):
    content: StoredText
    #: The revision the text was written from. Lines added since are kept.
    base_revision: int | None = Field(default=None, ge=0)


class ReportRequest(BaseModel):
    session_id: UUID
    content: StoredText = Field(min_length=1, max_length=50_000)
    #: The id the message gets, so a request sent again posts nothing new.
    message_id: UUID | None = None


class ReportResponse(BaseModel):
    chat_session_id: str


class _Target:
    """Whose memory a request is about, and from which session, if any."""

    def __init__(
        self,
        user_id: Annotated[str, Depends(get_current_user_id)],
        session_id: Annotated[UUID | None, Query()] = None,
        agent_profile_id: Annotated[UUID | None, Query()] = None,
        db: Session = Depends(get_db),
    ) -> None:
        self.db = db
        self.user_id = _user_uuid(user_id)
        self.session: SessionAgent | None = None
        self.profile: AgentProfile
        if agent_profile_id is not None:
            profile = agent_profile_queries.get_agent_profile(
                db, self.user_id, agent_profile_id
            )
            if profile is None:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Agent not found")
            self.profile = profile
        elif session_id is not None:
            try:
                self.session = agent_of_session(db, self.user_id, session_id)
            except AgentChatRefused as exc:
                raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
            self.profile = self.session.profile
        else:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Name a session or an agent",
            )

    @property
    def author(self) -> MemoryAuthor:
        if self.session is not None:
            return MemoryAuthor(session_id=self.session.session.id)
        return MemoryAuthor(user_id=self.user_id)

    def check_may_write(self) -> None:
        if self.session is None:
            return
        try:
            check_may_remember(self.db, self.session)
        except AgentChatRefused as exc:
            raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc

    def finish(self, action: str, change: MemoryChange) -> AgentMemoryBody:
        agent_name = self.profile.name
        save_memory_change(self.db, self.session, action, change)
        return AgentMemoryBody(
            agent_name=agent_name,
            content=change.content,
            revision=change.revision,
            line=change.line,
            changed=change.changed,
        )


Target = Annotated[_Target, Depends()]


@agent_memory_router.get("/agent-memory", response_model=AgentMemoryBody)
def read_agent_memory(target: Target) -> AgentMemoryBody:
    memory = agent_memory.read_memory(target.db, target.profile.id)
    return AgentMemoryBody(
        agent_name=target.profile.name,
        content=memory.content if memory else "",
        revision=memory.revision if memory else 0,
    )


@agent_memory_router.post("/agent-memory/remember", response_model=AgentMemoryBody)
def remember(request: RememberRequest, target: Target) -> AgentMemoryBody:
    target.check_may_write()
    try:
        change = agent_memory.remember(
            target.db,
            target.profile.id,
            request.note,
            author=target.author,
            section=request.section,
        )
    except (MemoryLineRefused, MemoryFull) as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    return target.finish("remember", change)


@agent_memory_router.post("/agent-memory/forget", response_model=AgentMemoryBody)
def forget(request: ForgetRequest, target: Target) -> AgentMemoryBody:
    target.check_may_write()
    try:
        change = agent_memory.forget(
            target.db, target.profile.id, request.note, author=target.author
        )
    except MemoryLineRefused as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    return target.finish("forget", change)


@agent_memory_router.put("/agent-memory", response_model=AgentMemoryBody)
def rewrite(request: RewriteRequest, target: Target) -> AgentMemoryBody:
    target.check_may_write()
    try:
        change = agent_memory.edit(
            target.db,
            target.profile.id,
            request.content,
            author=target.author,
            base_revision=request.base_revision,
        )
    except (MemoryFull, StaleMemoryEdit) as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            str(exc)
            or "That revision is no longer kept. Read the memory again and redo "
            "the edit.",
        ) from exc
    return target.finish("edit", change)


async def _notify(chat_session_id: UUID, content: str) -> None:
    with SessionLocal() as db:
        await send_message_notifications(
            db=db,
            instance_id=chat_session_id,
            content=content,
            requires_user_input=True,
        )


@agent_memory_router.post("/agent-reports", response_model=ReportResponse)
def report(
    request: ReportRequest,
    background_tasks: BackgroundTasks,
    user_id: Annotated[str, Depends(get_current_user_id)],
    db: Session = Depends(get_db),
) -> ReportResponse:
    """Post a session's result into its agent's chat with the user."""
    try:
        agent = agent_of_session(db, _user_uuid(user_id), request.session_id)
        chat_session_id, posted = post_report(
            db, agent, request.content, request.message_id
        )
    except AgentChatRefused as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    if posted:
        background_tasks.add_task(_notify, chat_session_id, request.content)
    return ReportResponse(chat_session_id=str(chat_session_id))
