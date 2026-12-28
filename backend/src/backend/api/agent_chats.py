"""An agent's memory and instructions, and pausing it: ``/api/v1/agents/{id}/…``.

Opening the chat itself is a ``spawn-session`` call (`protocol/agent_chat.py`),
since the agent runs on one of the person's computers.

A team's agent has one memory for the whole team, which every member who can
run the agent reads and edits. They read its instructions too, which only the
team's owner and admins change. Pausing is each person's own.
"""

from enum import Enum
from functools import partial
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from shared.agent_document import note_count
from shared.database.agent_documents import (
    INSTRUCTIONS,
    MEMORY,
    AgentDocument,
    DocumentFull,
    StaleEdit,
)
from shared.database.agent_profile_models import AgentProfile
from shared.database.models import User
from shared.database.session import get_db
from shared.stored_text import StoredText

from ..auth.dependencies import get_current_user
from ..db import agent_chat_queries as queries
from ..models import _utc_z
from .agent_profiles import (
    AgentProfileResponse,
    _load_editable,
    _load_or_404,
    _with_stats,
)
from .agents import _announce_message_change

router = APIRouter(tags=["agents"])


class DocumentName(str, Enum):
    MEMORY = "memory"
    INSTRUCTIONS = "instructions"


_DOCUMENTS: dict[DocumentName, AgentDocument] = {
    DocumentName.MEMORY: MEMORY,
    DocumentName.INSTRUCTIONS: INSTRUCTIONS,
}


class AgentDocumentResponse(BaseModel):
    content: str
    # Counts up with every change; 0 for one nothing was written to yet.
    revision: int
    # Lines of text, headings aside.
    lines: int
    max_chars: int
    updated_at: str | None = None


class AgentDocumentUpdate(BaseModel):
    content: StoredText
    # The revision the text was edited from. What was added since is kept.
    base_revision: int | None = Field(default=None, ge=0)


class RevisionRequest(BaseModel):
    revision: int = Field(ge=0)


class UndoRequest(BaseModel):
    revision: int = Field(ge=1)


class UndoResponse(AgentDocumentResponse):
    # False when nothing of that change was left to take back.
    changed: bool


class RevisionAuthorResponse(BaseModel):
    user_id: str
    name: str | None
    avatar_image_uri: str | None


class RevisionResponse(BaseModel):
    revision: int
    # remember (a line added), forget (one dropped), edit, restore or tidy (what
    # the agent learned from going through a chat)
    action: str
    # The one line that was added or dropped, when it was one.
    line: str | None
    created_at: str
    # None when the version before it is no longer kept.
    lines_added: int | None
    lines_removed: int | None
    # The person who made the change; None when the agent did.
    author: RevisionAuthorResponse | None
    # The session the agent made it from, if it is one of the caller's own.
    session_id: str | None
    session_name: str | None


class RevisionContentResponse(BaseModel):
    revision: int
    content: str


class AgentPauseRequest(BaseModel):
    paused: bool


def _shown(
    db: Session, document: AgentDocument, profile_id: UUID
) -> AgentDocumentResponse:
    state = document.read(db, profile_id)
    updated_at = document.updated_at(db, profile_id)
    return AgentDocumentResponse(
        content=state.content,
        revision=state.revision,
        lines=note_count(state.content),
        max_chars=document.max_chars,
        updated_at=_utc_z(updated_at) if updated_at else None,
    )


def _load_to_change(
    db: Session, user: User, profile_id: UUID, document: AgentDocument
) -> AgentProfile:
    load = _load_editable if document is INSTRUCTIONS else _load_or_404
    return load(db, user, profile_id)


def _conflict(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)


@router.get(
    "/agents/{profile_id}/documents/{name}", response_model=AgentDocumentResponse
)
def get_agent_document(
    profile_id: UUID,
    name: DocumentName,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentDocumentResponse:
    profile = _load_or_404(db, current_user, profile_id)
    return _shown(db, _DOCUMENTS[name], profile.id)


@router.put(
    "/agents/{profile_id}/documents/{name}", response_model=AgentDocumentResponse
)
def save_agent_document(
    profile_id: UUID,
    name: DocumentName,
    payload: AgentDocumentUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentDocumentResponse:
    document = _DOCUMENTS[name]
    profile = _load_to_change(db, current_user, profile_id, document)
    try:
        queries.save_document(
            db,
            document,
            current_user.id,
            profile.id,
            payload.content,
            payload.base_revision,
        )
    except DocumentFull as exc:
        raise _conflict(
            f"There is room for {document.max_chars} characters. Remove some lines."
        ) from exc
    except StaleEdit as exc:
        raise _conflict(
            "This has changed too much since you opened it. Copy your changes and "
            "open it again."
        ) from exc
    return _shown(db, document, profile.id)


@router.get(
    "/agents/{profile_id}/documents/{name}/revisions",
    response_model=list[RevisionResponse],
)
def list_agent_document_revisions(
    profile_id: UUID,
    name: DocumentName,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[RevisionResponse]:
    """The versions that are kept, newest first."""
    profile = _load_or_404(db, current_user, profile_id)
    return [
        RevisionResponse(
            revision=version.revision,
            action=version.action,
            line=version.line,
            created_at=_utc_z(version.created_at),
            lines_added=version.lines_added,
            lines_removed=version.lines_removed,
            author=RevisionAuthorResponse(
                user_id=str(version.author.id),
                name=version.author.display_name,
                avatar_image_uri=version.author.avatar_image_uri,
            )
            if version.author
            else None,
            session_id=str(version.session_id) if version.session_id else None,
            session_name=version.session_name,
        )
        for version in queries.document_versions(
            db, _DOCUMENTS[name], current_user.id, profile.id
        )
    ]


@router.get(
    "/agents/{profile_id}/documents/{name}/revisions/{revision}",
    response_model=RevisionContentResponse,
)
def get_agent_document_revision(
    profile_id: UUID,
    name: DocumentName,
    revision: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RevisionContentResponse:
    profile = _load_or_404(db, current_user, profile_id)
    content = _DOCUMENTS[name].content_at(db, profile.id, revision)
    if content is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Version not found"
        )
    return RevisionContentResponse(revision=revision, content=content)


@router.post(
    "/agents/{profile_id}/documents/{name}/restore",
    response_model=AgentDocumentResponse,
)
def restore_agent_document(
    profile_id: UUID,
    name: DocumentName,
    payload: RevisionRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentDocumentResponse:
    document = _DOCUMENTS[name]
    profile = _load_to_change(db, current_user, profile_id, document)
    try:
        queries.restore_document(
            db, document, current_user.id, profile.id, payload.revision
        )
    except StaleEdit as exc:
        raise _conflict("That version is no longer kept") from exc
    return _shown(db, document, profile.id)


@router.post("/agents/{profile_id}/documents/{name}/undo", response_model=UndoResponse)
def undo_agent_document_change(
    profile_id: UUID,
    name: DocumentName,
    payload: UndoRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UndoResponse:
    """Take back one change and keep the ones made after it."""
    document = _DOCUMENTS[name]
    profile = _load_to_change(db, current_user, profile_id, document)
    try:
        change = queries.undo_document_change(
            db,
            document,
            current_user.id,
            profile.id,
            payload.revision,
            announce=partial(_announce_message_change, db),
        )
    except StaleEdit as exc:
        raise _conflict(
            f"That change is too old to undo. Edit the {document.name}."
        ) from exc
    except DocumentFull as exc:
        raise _conflict(
            f"The {document.name} would be too long. Remove some lines first."
        ) from exc
    shown = _shown(db, document, profile.id)
    return UndoResponse(**shown.model_dump(), changed=change.changed)


@router.put("/agents/{profile_id}/paused", response_model=AgentProfileResponse)
def set_agent_paused(
    profile_id: UUID,
    payload: AgentPauseRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentProfileResponse:
    """Stop the agent from starting on its own: its schedules skip their runs
    and tasks assigned to it wait. It still answers in its chat."""
    profile = _load_or_404(db, current_user, profile_id)
    queries.set_paused(db, current_user.id, profile, payload.paused)
    return _with_stats(db, current_user.id, profile)
