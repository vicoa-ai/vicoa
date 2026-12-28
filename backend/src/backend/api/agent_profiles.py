"""Agent profiles API — ``/api/v1/agents`` (collaboration P1).

The user-facing "Agent": a named provider + model + config + instructions with an
avatar. Picked in one click when starting a session, referenced by an automation,
assignable to a task from P2.

A profile is personal (``team_id`` NULL) or a team's (§3.6). This router is the
dashboard, so it resolves both: every member *runs* a team's agents, its owner
and admins *edit* them (``can_edit_agent``) — the instructions run on every member's
machine that picks one. The CLI mirror in ``servers`` stays personal-only.

The clean ``/agents`` path is free because P0.5 renamed the *agent type* table
internals without touching its legacy ``/user-agents`` route (PR #39) — so the
good name lands on the resource users actually see, and no already-installed
mobile build breaks. See plans/todos/agent-profiles-p1.md §6.

Image endpoints deliberately mirror ``backend/api/users.py`` (the P0 avatar
reference) rather than re-deriving: same upload bound, same ``process_image``
validation, same served-URL indirection, same key-by-id-alone storage shape.
"""

import logging
from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from shared import access, storage
from shared.agent_catalog import known_agent_ids, normalize_session_config
from shared.agent_document import opening
from shared.agent_instructions import greeting
from shared.database.agent_documents import DocumentFull
from shared.database.agent_profile_models import AgentProfile
from shared.database.models import User
from shared.database.session import get_db
from shared.images import InvalidImageError, process_image
from shared.stored_text import StoredText

from ..auth.dependencies import get_current_user
from ..db import agent_profile_queries as queries
from ..db import collab_queries, task_queries
from ..db.agent_chat_queries import AgentStanding, chat_sessions, standing_of
from ..db.queries import get_agent_profile_instances
from ..models import AgentInstanceResponse, _utc_z
from .agents import _bridge_instance_update

logger = logging.getLogger(__name__)

router = APIRouter(tags=["agents"])

# Same bound as user avatars; decode memory is capped separately by
# shared.images.MAX_PIXELS.
MAX_AVATAR_UPLOAD_BYTES = 8 * 1024 * 1024
_INLINE_IMAGE_TYPES = {"image/jpeg", "image/png", "image/gif", "image/webp"}


def avatar_served_url(profile_id: UUID | str) -> str:
    """Backend-relative URL clients render (stored in ``avatar_image_uri``)."""
    return f"/api/v1/agents/{profile_id}/avatar"


def _normalize_agent_id(value: str) -> str:
    """Lowercase + check against the catalog, so a new agent needs no change here."""
    normalized = value.strip().lower()
    known = known_agent_ids()
    if normalized not in known:
        raise ValueError(f"agent must be one of: {', '.join(sorted(known))}")
    return normalized


class AgentProfileResponse(BaseModel):
    id: str
    # NULL ⇒ personal; set ⇒ the team's agent, shared with every member.
    team_id: str | None = None
    # Whether the caller may edit, archive or delete it: always for their own,
    # team owners/admins for a team's. The CLI mirror only ever serves the
    # caller's own, so the default is the true answer there.
    can_edit: bool = True
    name: str
    # The first paragraph of its instructions, on one line. Writing it writes that
    # paragraph.
    description: str | None
    avatar_image_uri: str | None
    avatar_source: str | None
    color: str | None
    emoji: str | None
    # Which drawn character it has. None: clients give it one from its id.
    character: str | None = None
    agent: str
    config: dict
    system_prompt: str | None
    default_machine_id: str | None
    default_project_id: str | None
    # How many of its task sessions may be mid-turn at once (task dispatch).
    max_concurrent_sessions: int = 2
    position: float
    is_archived: bool
    created_at: str
    updated_at: str
    # How many sessions this agent has started, and when any of them was last
    # active (``max(updated_at)``, not the newest start time — see
    # ``session_stats_by_profile``). ``None`` means "not computed": the
    # agent-facing mirror in ``servers/api/agent_profiles.py`` shares this model
    # and the CLI has no use for either number.
    session_count: int | None = None
    last_active_at: str | None = None
    # What the caller has with it (`db/agent_chat_queries.py`). Not computed for
    # the CLI either.
    chat_session_id: str | None = None
    # What that chat opens with.
    greeting: str | None = None
    # The agent's own folder, once it has one: its chat runs there.
    home: str | None = None
    # When the caller paused it, if they did.
    paused_at: str | None = None
    memory_lines: int | None = None
    # Whether what was said in its chats goes into its memory by itself.
    tidies_memory: bool = True


class AgentProfileCreate(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    agent: str
    description: StoredText | None = None
    color: str | None = Field(default=None, max_length=16)
    emoji: str | None = Field(default=None, max_length=16)
    character: str | None = Field(default=None, max_length=32)
    config: dict = Field(default_factory=dict)
    system_prompt: StoredText | None = None
    default_machine_id: UUID | None = None
    default_project_id: UUID | None = None
    max_concurrent_sessions: int = Field(default=2, ge=1, le=5)
    # Create in a team's list instead of the caller's own (team owner/admin).
    team_id: UUID | None = None

    @field_validator("agent")
    @classmethod
    def validate_agent(cls, value: str) -> str:
        return _normalize_agent_id(value)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("name must not be blank")
        return stripped


class AgentProfileUpdate(BaseModel):
    """All-optional PATCH. ``None`` means "not supplied" — use the model's
    ``model_fields_set`` so an explicit ``null`` can still clear a nullable field."""

    name: str | None = Field(default=None, min_length=1, max_length=64)
    agent: str | None = None
    description: StoredText | None = None
    color: str | None = Field(default=None, max_length=16)
    emoji: str | None = Field(default=None, max_length=16)
    character: str | None = Field(default=None, max_length=32)
    config: dict | None = None
    system_prompt: StoredText | None = None
    default_machine_id: UUID | None = None
    default_project_id: UUID | None = None
    max_concurrent_sessions: int | None = Field(default=None, ge=1, le=5)
    position: float | None = None
    is_archived: bool | None = None
    tidies_memory: bool | None = None
    # Move to a team's list (its owner/admin), or back to the caller's own
    # with an explicit ``null``.
    team_id: UUID | None = None

    @field_validator("agent")
    @classmethod
    def validate_agent(cls, value: str | None) -> str | None:
        return None if value is None else _normalize_agent_id(value)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("name must not be blank")
        return stripped


class AgentProfileDeleteResponse(BaseModel):
    """The affected-automation count powers the delete confirmation copy: those
    automations keep running off their fallback snapshot (plan §4)."""

    id: str
    automations_affected: int


def to_response(
    profile: AgentProfile,
    *,
    session_count: int | None = None,
    last_active_at: datetime | None = None,
    can_edit: bool = True,
    standing: AgentStanding | None = None,
) -> AgentProfileResponse:
    return AgentProfileResponse(
        id=str(profile.id),
        team_id=str(profile.team_id) if profile.team_id else None,
        can_edit=can_edit,
        name=profile.name,
        description=opening(profile.system_prompt or ""),
        avatar_image_uri=profile.avatar_image_uri,
        avatar_source=profile.avatar_source,
        color=profile.color,
        emoji=profile.emoji,
        character=profile.character,
        agent=profile.agent,
        config=profile.config or {},
        system_prompt=profile.system_prompt,
        default_machine_id=(
            str(profile.default_machine_id) if profile.default_machine_id else None
        ),
        default_project_id=(
            str(profile.default_project_id) if profile.default_project_id else None
        ),
        max_concurrent_sessions=profile.max_concurrent_sessions,
        position=profile.position,
        is_archived=profile.is_archived,
        created_at=profile.created_at.isoformat(),
        updated_at=profile.updated_at.isoformat(),
        session_count=session_count,
        last_active_at=_utc_z(last_active_at) if last_active_at else None,
        chat_session_id=str(standing.chat_session_id)
        if standing and standing.chat_session_id
        else None,
        greeting=greeting(profile) if standing else None,
        home=standing.home if standing else None,
        paused_at=_utc_z(standing.paused_at)
        if standing and standing.paused_at
        else None,
        memory_lines=standing.memory_lines if standing else None,
        tidies_memory=profile.tidies_memory,
    )


def _with_stats(
    db: Session, user_id: UUID, profile: AgentProfile
) -> AgentProfileResponse:
    """Single-profile response carrying its session count and recency.

    Every endpoint that returns one profile goes through here, so a PATCH
    response can't hand the client a row whose stats are suddenly ``null`` and
    blank them out of the list it just edited.
    """
    count, last = queries.session_stats_by_profile(db, user_id, [profile.id]).get(
        profile.id, (0, None)
    )
    return to_response(
        profile,
        session_count=count,
        last_active_at=last,
        can_edit=access.can_edit_agent(db, user_id, profile),
        standing=standing_of(db, user_id, [profile.id])[profile.id],
    )


def _load_or_404(db: Session, user: User, profile_id: UUID) -> AgentProfile:
    profile = queries.get_agent_profile(db, user.id, profile_id, sharing=True)
    if profile is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found"
        )
    return profile


def _load_editable(db: Session, user: User, profile_id: UUID) -> AgentProfile:
    """A profile the caller can see *and* change: 404 when invisible, 403 when
    it is a team agent and they are a plain member."""
    profile = _load_or_404(db, user, profile_id)
    if not access.can_edit_agent(db, user.id, profile):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the team's owner and admins can change its agents",
        )
    return profile


def _require_team_admin(db: Session, user: User, team_id: UUID) -> None:
    """Placing an agent in a team's list is the team owner's or an admin's."""
    try:
        collab_queries.require_team(db, user.id, team_id, minimum="admin")
    except collab_queries.TeamNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Team not found"
        ) from exc
    except collab_queries.TeamPermissionError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the team's owner and admins can add agents to it",
        ) from exc


def _require_project(db: Session, user: User, project_id: UUID | None) -> None:
    if (
        project_id is not None
        and task_queries.get_accessible_project(db, user.id, project_id, sharing=True)
        is None
    ):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Project not found"
        )


def _name_conflict(name: str | None, team_id: UUID | None) -> HTTPException:
    # The only unique constraints here are (user_id, lower(name)) among
    # personal rows and (team_id, lower(name)) among a team's, both over
    # non-archived rows only.
    owner = "This team already has" if team_id is not None else "You already have"
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail=f"{owner} an agent named '{name}'",
    )


@router.get("/agents", response_model=list[AgentProfileResponse])
def list_agents(
    include_archived: bool = False,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AgentProfileResponse]:
    profiles = queries.list_agent_profiles(
        db, current_user.id, include_archived=include_archived, sharing=True
    )
    stats = queries.session_stats_by_profile(
        db, current_user.id, [p.id for p in profiles]
    )
    standing = standing_of(db, current_user.id, [p.id for p in profiles])
    editable_teams = queries.editable_team_ids(
        db, current_user.id, {p.team_id for p in profiles if p.team_id is not None}
    )
    return [
        to_response(
            p,
            session_count=stats.get(p.id, (0, None))[0],
            last_active_at=stats.get(p.id, (0, None))[1],
            can_edit=(
                p.team_id in editable_teams
                if p.team_id is not None
                else p.user_id == current_user.id
            ),
            standing=standing[p.id],
        )
        for p in profiles
    ]


@router.post(
    "/agents", response_model=AgentProfileResponse, status_code=status.HTTP_201_CREATED
)
def create_agent(
    payload: AgentProfileCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentProfileResponse:
    if payload.team_id is not None:
        _require_team_admin(db, current_user, payload.team_id)
    _require_project(db, current_user, payload.default_project_id)
    try:
        profile = queries.create_agent_profile(
            db,
            current_user.id,
            team_id=payload.team_id,
            name=payload.name,
            description=payload.description,
            color=payload.color,
            emoji=payload.emoji,
            character=payload.character,
            agent=payload.agent,
            config=normalize_session_config(payload.config, payload.agent),
            system_prompt=payload.system_prompt,
            default_machine_id=payload.default_machine_id,
            default_project_id=payload.default_project_id,
            max_concurrent_sessions=payload.max_concurrent_sessions,
            position=queries.next_position(db, current_user.id, payload.team_id),
        )
    except DocumentFull as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    except IntegrityError as exc:
        db.rollback()
        raise _name_conflict(payload.name, payload.team_id) from exc
    return _with_stats(db, current_user.id, profile)


@router.get("/agents/{profile_id}", response_model=AgentProfileResponse)
def get_agent(
    profile_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentProfileResponse:
    return _with_stats(db, current_user.id, _load_or_404(db, current_user, profile_id))


@router.patch("/agents/{profile_id}", response_model=AgentProfileResponse)
def update_agent(
    profile_id: UUID,
    payload: AgentProfileUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentProfileResponse:
    profile = _load_editable(db, current_user, profile_id)
    supplied = payload.model_dump(exclude_unset=True)
    # Not nullable: an explicit null leaves them as they are.
    for key in ("max_concurrent_sessions", "tidies_memory"):
        if supplied.get(key, 0) is None:
            supplied.pop(key)
    if supplied.get("default_project_id") != profile.default_project_id:
        _require_project(db, current_user, supplied.get("default_project_id"))

    # Moving between the caller's own list and a team's. Into a team needs
    # its owner/admin; out of one makes the caller the owner. The list
    # position restarts at the end of the destination list.
    if "team_id" in supplied and supplied["team_id"] != profile.team_id:
        target = supplied["team_id"]
        if target is not None:
            _require_team_admin(db, current_user, target)
        else:
            supplied["user_id"] = current_user.id
        supplied.setdefault(
            "position", queries.next_position(db, current_user.id, target)
        )
    else:
        supplied.pop("team_id", None)

    # `agent` and `config` move together: the column is authoritative, so a
    # config sent alongside a new agent is re-stamped with it, and changing the
    # agent alone still has to re-stamp the stored blob or the two would disagree.
    next_agent = supplied.get("agent", profile.agent)
    if "config" in supplied or "agent" in supplied:
        supplied["config"] = normalize_session_config(
            supplied.get("config", profile.config), next_agent
        )

    try:
        updated = queries.update_agent_profile(db, current_user.id, profile, supplied)
    except DocumentFull as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    except IntegrityError as exc:
        db.rollback()
        raise _name_conflict(
            supplied.get("name", profile.name),
            supplied.get("team_id", profile.team_id),
        ) from exc
    if "name" in supplied or "is_archived" in supplied:
        for session in chat_sessions(db, updated.id):
            _bridge_instance_update(db, session.id, session.user_id)
    return _with_stats(db, current_user.id, updated)


@router.delete("/agents/{profile_id}", response_model=AgentProfileDeleteResponse)
def delete_agent(
    profile_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentProfileDeleteResponse:
    profile = _load_editable(db, current_user, profile_id)
    affected = queries.count_automations_using(db, profile.id)
    if profile.avatar_image_uri:
        try:
            storage.delete_object(storage.agent_profile_avatar_key(str(profile.id)))
        except Exception:
            # An orphaned S3 object is harmless; never fail the delete on it.
            logger.warning("agent avatar S3 delete failed for %s", profile.id)
    chats = [(s.id, s.user_id) for s in chat_sessions(db, profile.id)]
    queries.delete_agent_profile(db, profile)
    for session_id, owner_id in chats:
        _bridge_instance_update(db, session_id, owner_id)
    return AgentProfileDeleteResponse(id=str(profile_id), automations_affected=affected)


@router.get("/agents/{profile_id}/sessions", response_model=list[AgentInstanceResponse])
def list_agent_sessions(
    profile_id: UUID,
    limit: int = Query(default=50, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AgentInstanceResponse]:
    """This agent's run history: the sessions it has started, newest first.

    A sub-resource rather than a filter on ``/agent-instances`` because it is a
    different question — "what has this agent done", not "what am I running" —
    and because ownership of the profile is then checked in exactly one place
    (``_load_or_404``) instead of being a second predicate on the shared list
    query every client already depends on.
    """
    profile = _load_or_404(db, current_user, profile_id)
    return get_agent_profile_instances(db, profile.id, current_user.id, limit=limit)


@router.put("/agents/{profile_id}/avatar", response_model=AgentProfileResponse)
def upload_agent_avatar(
    profile_id: UUID,
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentProfileResponse:
    profile = _load_editable(db, current_user, profile_id)
    raw = file.file.read(MAX_AVATAR_UPLOAD_BYTES + 1)
    if len(raw) > MAX_AVATAR_UPLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Image exceeds {MAX_AVATAR_UPLOAD_BYTES // (1024 * 1024)}MB limit",
        )
    if not raw:
        raise HTTPException(status_code=400, detail="File is empty")
    try:
        processed = process_image(raw)
    except InvalidImageError as exc:
        raise HTTPException(
            status_code=400, detail="Not a valid image in a supported format"
        ) from exc

    try:
        storage.upload_attachment(
            storage.agent_profile_avatar_key(str(profile.id)),
            processed.data,
            processed.mime_type,
        )
    except Exception as exc:
        logger.exception("agent avatar upload to S3 failed")
        raise HTTPException(status_code=502, detail="Failed to store image") from exc

    return _with_stats(
        db,
        current_user.id,
        queries.set_agent_profile_avatar(
            db, profile, avatar_image_uri=avatar_served_url(profile.id)
        ),
    )


@router.delete("/agents/{profile_id}/avatar", response_model=AgentProfileResponse)
def delete_agent_avatar(
    profile_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AgentProfileResponse:
    profile = _load_editable(db, current_user, profile_id)
    if profile.avatar_image_uri:
        try:
            storage.delete_object(storage.agent_profile_avatar_key(str(profile.id)))
        except Exception:
            logger.warning("agent avatar S3 delete failed for %s", profile.id)
    return _with_stats(
        db, current_user.id, queries.clear_agent_profile_avatar(db, profile)
    )


@router.get("/agents/{profile_id}/avatar")
def get_agent_avatar(
    profile_id: UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Serve an agent's avatar bytes to whoever can see the agent: its owner,
    or for a team agent every active member of the team."""
    profile = queries.get_agent_profile(db, current_user.id, profile_id, sharing=True)
    if profile is None or not profile.avatar_image_uri:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Avatar not found"
        )
    try:
        data, content_type = storage.download_object(
            storage.agent_profile_avatar_key(str(profile_id))
        )
    except Exception as exc:
        logger.exception("agent avatar download from S3 failed")
        raise HTTPException(status_code=502, detail="Failed to fetch image") from exc
    if content_type not in _INLINE_IMAGE_TYPES:
        content_type = "application/octet-stream"
    return Response(
        content=data,
        media_type=content_type,
        headers={
            # Short-lived: the URL is stable across replacements, so clients
            # cache-bust on the profile's updated_at instead.
            "Cache-Control": "private, max-age=300",
            "X-Content-Type-Options": "nosniff",
        },
    )
