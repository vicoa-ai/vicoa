"""Reads/writes against ``agent_profiles`` (collaboration P1).

Same division of labour as ``user_queries`` / ``task_queries``: the router
validates and shapes, this layer owns the transaction. Keeping ``db.commit()``
here rather than in ``backend/api/`` is also what keeps
``scripts/check_websocket_freeze.py`` happy.

Every function takes ``user_id`` and filters on it — house rule, and here it is
load-bearing twice over: a profile carries a ``system_prompt`` that is injected
into someone's agent process, so a cross-user read would be an instruction
-injection surface, not just a data leak.

Two lenses, as in ``task_queries``: the owner-only default sees the caller's
*personal* profiles (what the CLI mirror in ``servers`` serves); ``sharing=True``
— the dashboard — adds the agents of every team the caller is an active member
of (§3.6, ``team_id`` NULL ⇒ personal). A team agent is *used* by any member
and *edited* by the team's owner and admins only (``can_edit_agent``): its
instructions run on every member's machine that picks it.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from shared import access
from shared.agent_document import join_paragraphs, with_opening
from shared.agent_profile_resolution import usable_profile_filter
from shared.database.agent_chats import tell_chats_again
from shared.database.agent_documents import INSTRUCTIONS, DocumentAuthor
from shared.database.agent_profile_models import AgentProfile

from .agent_chat_queries import chat_sessions, close_chats


def _personal_filter(user_id: UUID):
    return and_(AgentProfile.user_id == user_id, AgentProfile.team_id.is_(None))


def _visible_filter(user_id: UUID, *, sharing: bool):
    return usable_profile_filter(user_id) if sharing else _personal_filter(user_id)


def list_agent_profiles(
    db: Session,
    user_id: UUID,
    *,
    include_archived: bool = False,
    sharing: bool = False,
) -> list[AgentProfile]:
    """The user's profiles in picker order: personal first, then each team's,
    each in position order (then creation)."""
    stmt = select(AgentProfile).where(_visible_filter(user_id, sharing=sharing))
    if not include_archived:
        stmt = stmt.where(AgentProfile.is_archived.is_(False))
    stmt = stmt.order_by(
        AgentProfile.team_id.asc().nullsfirst(),
        AgentProfile.position.asc(),
        AgentProfile.created_at.asc(),
    )
    return list(db.execute(stmt).scalars())


def get_agent_profile(
    db: Session, user_id: UUID, profile_id: UUID, *, sharing: bool = False
) -> AgentProfile | None:
    return db.execute(
        select(AgentProfile).where(
            AgentProfile.id == profile_id, _visible_filter(user_id, sharing=sharing)
        )
    ).scalar_one_or_none()


def editable_team_ids(db: Session, user_id: UUID, team_ids: set[UUID]) -> set[UUID]:
    """Which of these teams the caller administers — `can_edit_agent` for a whole
    list in one query."""
    if not team_ids:
        return set()
    roles = access.team_roles(db, user_id)
    return {t for t in team_ids if roles.get(t) in ("owner", "admin")}


def get_agent_profile_by_name(
    db: Session, user_id: UUID, name: str
) -> AgentProfile | None:
    """Resolve by name, case-insensitively — how the CLI addresses a profile.

    Matches the ``uq_agent_profiles_user_name`` predicate (non-archived only), so
    a name freed by archiving resolves to the live row that reused it.
    """
    return db.execute(
        select(AgentProfile).where(
            _personal_filter(user_id),
            AgentProfile.is_archived.is_(False),
            func.lower(AgentProfile.name) == name.strip().lower(),
        )
    ).scalar_one_or_none()


def next_position(db: Session, user_id: UUID, team_id: UUID | None = None) -> float:
    """Append-at-end position for a new profile in its owner's list."""
    owner = (
        AgentProfile.team_id == team_id
        if team_id is not None
        else _personal_filter(user_id)
    )
    highest = db.execute(select(func.max(AgentProfile.position)).where(owner)).scalar()
    return float(highest or 0.0) + 1.0


def create_agent_profile(
    db: Session,
    user_id: UUID,
    *,
    description: str | None = None,
    system_prompt: str | None = None,
    **fields,
) -> AgentProfile:
    """`description` is the first paragraph of its instructions, given apart."""
    profile = AgentProfile(user_id=user_id, **fields)
    db.add(profile)
    db.flush()
    INSTRUCTIONS.edit(
        db,
        profile.id,
        join_paragraphs(description, system_prompt),
        author=DocumentAuthor(user_id=user_id),
    )
    db.commit()
    db.refresh(profile)
    return profile


def update_agent_profile(
    db: Session, user_id: UUID, profile: AgentProfile, updates: dict
) -> AgentProfile:
    """An agent's chat goes by the agent's name, so a new name renames it too, and
    archiving the agent archives its chat."""
    project = profile.default_project_id
    texts = {
        key: updates[key] for key in ("description", "system_prompt") if key in updates
    }
    for key, value in updates.items():
        if key not in texts:
            setattr(profile, key, value)
    if texts:
        _write_instructions(db, user_id, profile, texts)
    if profile.default_project_id != project:
        tell_chats_again(db, profile.id)
    if "name" in updates:
        for session in chat_sessions(db, profile.id):
            session.name = profile.name
    db.commit()
    if updates.get("is_archived"):
        close_chats(db, profile.id)
    db.refresh(profile)
    return profile


def _write_instructions(
    db: Session, user_id: UUID, profile: AgentProfile, texts: dict[str, str | None]
) -> None:
    """From a client that knows an agent's description and its instructions as two
    fields: the first is the first paragraph of the second."""
    content = texts.get("system_prompt", profile.system_prompt) or ""
    if "description" in texts:
        content = with_opening(content, texts["description"])
    INSTRUCTIONS.edit(db, profile.id, content, author=DocumentAuthor(user_id=user_id))


def delete_agent_profile(db: Session, profile: AgentProfile) -> None:
    """Hard delete. Both referencing FKs are ``ON DELETE SET NULL``, so sessions
    keep their snapshot and automations fall back to theirs (see §4 of the plan).
    Its chat is archived."""
    close_chats(db, profile.id)
    db.delete(profile)
    db.commit()


def set_agent_profile_avatar(
    db: Session, profile: AgentProfile, *, avatar_image_uri: str
) -> AgentProfile:
    profile.avatar_image_uri = avatar_image_uri
    profile.avatar_source = "user"
    db.commit()
    db.refresh(profile)
    return profile


def clear_agent_profile_avatar(db: Session, profile: AgentProfile) -> AgentProfile:
    """Drop the image so the profile renders as a generated initial square.

    Unlike a user, an agent has no IdP seed to guard against, so ``avatar_source``
    goes back to NULL rather than being pinned to ``'user'``.
    """
    profile.avatar_image_uri = None
    profile.avatar_source = None
    db.commit()
    db.refresh(profile)
    return profile


def count_automations_using(db: Session, profile_id: UUID) -> int:
    """How many automations reference this profile — the delete-warning number."""
    from shared.database.automation_models import Automation

    return int(
        db.execute(
            select(func.count())
            .select_from(Automation)
            .where(Automation.agent_profile_id == profile_id)
        ).scalar()
        or 0
    )


def session_stats_by_profile(
    db: Session, user_id: UUID, profile_ids: list[UUID]
) -> dict[UUID, tuple[int, datetime | None]]:
    """``{profile_id: (session_count, last_active_at)}`` — one grouped query.

    Powers the agent row's "N sessions" and "used 2h ago". Uses the partial
    ``ix_agent_instances_agent_profile`` index. Recency goes by messages, as in
    History: ``updated_at`` moves with every heartbeat of a session that is idle.
    """
    from backend.db.history_queries import last_active
    from shared.database.agent_instances import AgentInstance
    from shared.database.enums import AgentStatus

    if not profile_ids:
        return {}
    rows = db.execute(
        select(
            AgentInstance.agent_profile_id,
            func.count(),
            func.max(last_active()),
        )
        .where(
            AgentInstance.agent_profile_id.in_(profile_ids),
            AgentInstance.user_id == user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
        .group_by(AgentInstance.agent_profile_id)
    ).all()
    return {row[0]: (row[1], row[2]) for row in rows}
