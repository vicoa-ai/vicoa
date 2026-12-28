"""An agent's memory, its instructions and its chat, for the agent itself
(`vicoa agent …`).

Addressed by the session the agent runs in, which is what an agent knows about
itself (`$VICOA_AGENT_INSTANCE_ID`), or by the agent's id, for a person at a
terminal. The caller's own sessions and own agents only.
"""

from enum import Enum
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
    check_may_write,
    post_report,
    save_document_change,
)
from servers.session_starts import resume_instructions_blocking
from servers.shared.notification_utils import send_message_notifications
from shared.agent_document import LineRefused
from shared.agent_instructions import memory_changes
from shared.database.agent_documents import (
    INSTRUCTIONS,
    MEMORY,
    AgentDocument,
    DocumentAuthor,
    DocumentChange,
    StaleEdit,
)
from shared.database.agent_profile_models import AgentProfile
from shared.database.session import SessionLocal, get_db
from shared.stored_text import StoredText

from .agent_profiles import _user_uuid
from .auth import get_current_user_id

agent_documents_router = APIRouter(tags=["agent-documents"])


class DocumentName(str, Enum):
    MEMORY = "memory"
    INSTRUCTIONS = "instructions"


_DOCUMENTS: dict[DocumentName, AgentDocument] = {
    DocumentName.MEMORY: MEMORY,
    DocumentName.INSTRUCTIONS: INSTRUCTIONS,
}


class AgentDocumentBody(BaseModel):
    agent_name: str
    content: str
    revision: int
    #: The line that was added or dropped.
    line: str | None = None
    #: False when there was nothing to change.
    changed: bool = True


class AddLineRequest(BaseModel):
    note: StoredText = Field(min_length=1)
    section: StoredText | None = Field(default=None, max_length=80)


class DropLineRequest(BaseModel):
    note: StoredText = Field(min_length=1)


class RewriteRequest(BaseModel):
    content: StoredText
    #: The revision the text was written from. Lines added since are kept.
    base_revision: int | None = Field(default=None, ge=0)


class SessionInstructionsResponse(BaseModel):
    instructions: str | None


class MemoryChangesResponse(BaseModel):
    #: None when it says the same as before.
    changes: str | None


class ReportRequest(BaseModel):
    session_id: UUID
    content: StoredText = Field(min_length=1, max_length=50_000)
    #: The id the message gets, so a request sent again posts nothing new.
    message_id: UUID | None = None


class ReportResponse(BaseModel):
    chat_session_id: str


class _Target:
    """Whose document a request is about, and from which session, if any."""

    def __init__(
        self,
        name: DocumentName,
        user_id: Annotated[str, Depends(get_current_user_id)],
        session_id: Annotated[UUID | None, Query()] = None,
        agent_profile_id: Annotated[UUID | None, Query()] = None,
        db: Session = Depends(get_db),
    ) -> None:
        self.db = db
        self.document = _DOCUMENTS[name]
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
    def author(self) -> DocumentAuthor:
        if self.session is not None:
            return DocumentAuthor(session_id=self.session.session.id)
        return DocumentAuthor(user_id=self.user_id)

    def check_may_write(self) -> None:
        if self.session is None:
            return
        try:
            check_may_write(self.db, self.session, self.document)
        except AgentChatRefused as exc:
            raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc

    def finish(self, action: str, change: DocumentChange) -> AgentDocumentBody:
        agent_name = self.profile.name
        save_document_change(self.db, self.session, self.document, action, change)
        return AgentDocumentBody(
            agent_name=agent_name,
            content=change.content,
            revision=change.revision,
            line=change.line,
            changed=change.changed,
        )


Target = Annotated[_Target, Depends()]


@agent_documents_router.get("/agent-documents/{name}", response_model=AgentDocumentBody)
def read_document(target: Target) -> AgentDocumentBody:
    state = target.document.read(target.db, target.profile.id)
    return AgentDocumentBody(
        agent_name=target.profile.name,
        content=state.content,
        revision=state.revision,
    )


@agent_documents_router.post(
    "/agent-documents/{name}/add", response_model=AgentDocumentBody
)
def add_line(request: AddLineRequest, target: Target) -> AgentDocumentBody:
    target.check_may_write()
    try:
        change = target.document.add_line(
            target.db,
            target.profile.id,
            request.note,
            author=target.author,
            section=request.section,
        )
    except LineRefused as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    return target.finish("remember", change)


@agent_documents_router.post(
    "/agent-documents/{name}/drop", response_model=AgentDocumentBody
)
def drop_line(request: DropLineRequest, target: Target) -> AgentDocumentBody:
    target.check_may_write()
    try:
        change = target.document.drop_line(
            target.db, target.profile.id, request.note, author=target.author
        )
    except LineRefused as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    return target.finish("forget", change)


@agent_documents_router.put("/agent-documents/{name}", response_model=AgentDocumentBody)
def rewrite(request: RewriteRequest, target: Target) -> AgentDocumentBody:
    target.check_may_write()
    try:
        change = target.document.edit(
            target.db,
            target.profile.id,
            request.content,
            author=target.author,
            base_revision=request.base_revision,
        )
    except LineRefused as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    except StaleEdit as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "That revision is no longer kept. Print it again and redo the edit.",
        ) from exc
    return target.finish("edit", change)


@agent_documents_router.get(
    "/agent-instances/{instance_id}/instructions",
    response_model=SessionInstructionsResponse,
)
def session_instructions(
    instance_id: UUID,
    user_id: Annotated[str, Depends(get_current_user_id)],
) -> SessionInstructionsResponse:
    """What the session's agent would be told if it were launched now, for a runner
    whose chat got a message with `new_instructions`."""
    return SessionInstructionsResponse(
        instructions=resume_instructions_blocking(_user_uuid(user_id), instance_id)
    )


@agent_documents_router.get(
    "/agent-instances/{instance_id}/memory-changes",
    response_model=MemoryChangesResponse,
)
def session_memory_changes(
    instance_id: UUID,
    since: Annotated[int, Query(ge=0)],
    user_id: Annotated[str, Depends(get_current_user_id)],
    db: Session = Depends(get_db),
) -> MemoryChangesResponse:
    """What changed in the memory of the session's agent after version `since`, for a
    runner whose chat got a message with `new_memory_since`."""
    try:
        agent = agent_of_session(db, _user_uuid(user_id), instance_id)
    except AgentChatRefused as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    return MemoryChangesResponse(changes=memory_changes(db, agent.profile, since))


async def _notify(chat_session_id: UUID, content: str) -> None:
    with SessionLocal() as db:
        await send_message_notifications(
            db=db,
            instance_id=chat_session_id,
            content=content,
            requires_user_input=True,
        )


@agent_documents_router.post("/agent-reports", response_model=ReportResponse)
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
