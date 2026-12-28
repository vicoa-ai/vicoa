"""An agent's memory, and pausing it: ``/api/v1/agents/{id}/…``.

Opening the chat itself is a ``spawn-session`` call (`protocol/agent_chat.py`),
since the agent runs on one of the person's computers.

A team's agent has one memory for the whole team, which every member who can
run the agent reads and edits. Pausing is each person's own.
"""

from functools import partial
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from shared.database.agent_memory import StaleMemoryEdit
from shared.database.models import User
from shared.database.session import get_db
from shared.memory_document import MEMORY_MAX_CHARS, MemoryFull, note_count
from shared.stored_text import StoredText

from ..auth.dependencies import get_current_user
from ..db import agent_chat_queries as queries
from ..models import _utc_z
from .agent_profiles import AgentProfileResponse, _load_or_404, _with_stats
from .agents import _announce_message_change

router = APIRouter(tags=["agents"])


class AgentMemoryResponse(BaseModel):
    content: str
    # Counts up with every change; 0 for a memory nothing was written to yet.
    revision: int
    # Lines of memory, headings aside.
    lines: int
    max_chars: int = MEMORY_MAX_CHARS
    updated_at: str | None = None


class AgentMemoryUpdate(BaseModel):
    content: StoredText
    # The revision the text was edited from. What was added since is kept.
    base_revision: int | None = Field(default=None, ge=0)


class MemoryRevisionRequest(BaseModel):
    revision: int = Field(ge=0)


class MemoryUndoRequest(BaseModel):
    revision: int = Field(ge=1)


class MemoryUndoResponse(AgentMemoryResponse):
    # False when nothing of that change was left to take back.
    changed: bool


class MemoryAuthorResponse(BaseModel):
    user_id: str
    name: str | None
    avatar_image_uri: str | None


class MemoryRevisionResponse(BaseModel):
    revision: int
    # remember, forget, edit or restore
    action: str
    # The one line that was added or dropped, when it was one.
    line: str | None
    created_at: str
    # None when the version before it is no longer kept.
    lines_added: int | None
    lines_removed: int | None
    # The person who made the change; None when the agent did.
    author: MemoryAuthorResponse | None
    # The session the agent made it from, if it is one of the caller's own.
    session_id: str | None
    session_name: str | None


class MemoryRevisionContentResponse(BaseModel):
    revision: int
    content: str


class AgentPauseRequest(BaseModel):
    paused: bool


def _memory(db: Session, profile_id: UUID) -> AgentMemoryResponse:
    memory = queries.read_memory(db, profile_id)
    if memory is None:
        return AgentMemoryResponse(content="", revision=0, lines=0)
    return AgentMemoryResponse(
        content=memory.content,
        revision=memory.revision,
        lines=note_count(memory.content),
        updated_at=_utc_z(memory.updated_at) if memory.revision else None,
    )


def _conflict(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)


@router.get("/agents/{profile_id}/memory", response_model=AgentMemoryResponse)
def get_agent_memory(
    profile_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentMemoryResponse:
    return _memory(db, _load_or_404(db, current_user, profile_id).id)


@router.put("/agents/{profile_id}/memory", response_model=AgentMemoryResponse)
def save_agent_memory(
    profile_id: UUID,
    payload: AgentMemoryUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentMemoryResponse:
    profile = _load_or_404(db, current_user, profile_id)
    try:
        queries.save_memory(
            db, current_user.id, profile.id, payload.content, payload.base_revision
        )
    except MemoryFull as exc:
        raise _conflict(
            f"Memory can be at most {MEMORY_MAX_CHARS} characters. Remove some lines."
        ) from exc
    except StaleMemoryEdit as exc:
        raise _conflict(
            "This memory has changed too much since you opened it. Copy your "
            "changes and open it again."
        ) from exc
    return _memory(db, profile.id)


@router.get(
    "/agents/{profile_id}/memory/revisions",
    response_model=list[MemoryRevisionResponse],
)
def list_agent_memory_revisions(
    profile_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[MemoryRevisionResponse]:
    """The versions that are kept, newest first."""
    profile = _load_or_404(db, current_user, profile_id)
    return [
        MemoryRevisionResponse(
            revision=version.revision,
            action=version.action,
            line=version.line,
            created_at=_utc_z(version.created_at),
            lines_added=version.lines_added,
            lines_removed=version.lines_removed,
            author=MemoryAuthorResponse(
                user_id=str(version.author.id),
                name=version.author.display_name,
                avatar_image_uri=version.author.avatar_image_uri,
            )
            if version.author
            else None,
            session_id=str(version.session_id) if version.session_id else None,
            session_name=version.session_name,
        )
        for version in queries.memory_versions(db, current_user.id, profile.id)
    ]


@router.get(
    "/agents/{profile_id}/memory/revisions/{revision}",
    response_model=MemoryRevisionContentResponse,
)
def get_agent_memory_revision(
    profile_id: UUID,
    revision: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> MemoryRevisionContentResponse:
    profile = _load_or_404(db, current_user, profile_id)
    content = queries.memory_version_content(db, profile.id, revision)
    if content is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Version not found"
        )
    return MemoryRevisionContentResponse(revision=revision, content=content)


@router.post("/agents/{profile_id}/memory/restore", response_model=AgentMemoryResponse)
def restore_agent_memory(
    profile_id: UUID,
    payload: MemoryRevisionRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentMemoryResponse:
    profile = _load_or_404(db, current_user, profile_id)
    try:
        queries.restore_memory(db, current_user.id, profile.id, payload.revision)
    except StaleMemoryEdit as exc:
        raise _conflict("That version is no longer kept") from exc
    return _memory(db, profile.id)


@router.post("/agents/{profile_id}/memory/undo", response_model=MemoryUndoResponse)
def undo_agent_memory_change(
    profile_id: UUID,
    payload: MemoryUndoRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> MemoryUndoResponse:
    """Take back one change and keep the ones made after it."""
    profile = _load_or_404(db, current_user, profile_id)
    try:
        change = queries.undo_memory_change(
            db,
            current_user.id,
            profile.id,
            payload.revision,
            announce=partial(_announce_message_change, db),
        )
    except StaleMemoryEdit as exc:
        raise _conflict("That change is too old to undo. Edit the memory.") from exc
    except MemoryFull as exc:
        raise _conflict("Memory is full. Remove some lines first.") from exc
    memory = _memory(db, profile.id)
    return MemoryUndoResponse(**memory.model_dump(), changed=change.changed)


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
