"""Sessions ordered by their newest message, not `updated_at`: an import, a rename or
a read marker touches the row without anything having been said in it."""

from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CTE,
    ColumnElement,
    String,
    cast,
    exists,
    func,
    literal,
    select,
    tuple_,
)
from sqlalchemy.orm import Session

from protocol.started_sessions import STARTED_BY_SESSION_ID
from shared.database import AgentInstance, AgentType, Message
from shared.database.automation_models import Automation, AutomationRun
from shared.database.enums import AgentStatus
from shared.session_resume import agent_session_handle

from .queries import CLOSED_STATUSES, _get_instance_message_stats
from .search_queries import _has_every_word

HistoryPosition = tuple[datetime, UUID]


def _agent_sessions(user_id: UUID, agent_profile_id: UUID) -> CTE:
    """The ids of the agent's own sessions, and of all that were started from them."""
    found = (
        select(AgentInstance.id)
        .where(
            AgentInstance.user_id == user_id,
            AgentInstance.agent_profile_id == agent_profile_id,
        )
        .cte("agent_sessions", recursive=True)
    )
    return found.union(
        select(AgentInstance.id)
        .join(
            found,
            AgentInstance.instance_metadata[STARTED_BY_SESSION_ID].astext
            == cast(found.c.id, String),
        )
        .where(AgentInstance.user_id == user_id)
    )


def last_active() -> ColumnElement[datetime]:
    """When something was last said in the session a query is at."""
    newest_message = (
        select(Message.created_at)
        .where(Message.agent_instance_id == AgentInstance.id)
        .order_by(Message.created_at.desc())
        .limit(1)
        .correlate(AgentInstance)
        .scalar_subquery()
    )
    return func.coalesce(newest_message, AgentInstance.started_at)


def _is_scheduled() -> ColumnElement[bool]:
    """Whether a run of an automation is what the session is. One that an
    automation keeps writing to is not."""
    return (
        exists()
        .where(
            AutomationRun.agent_instance_id == AgentInstance.id,
            Automation.id == AutomationRun.automation_id,
            Automation.agent_instance_id.is_distinct_from(AgentInstance.id),
        )
        .correlate(AgentInstance)
    )


def list_session_history(
    db: Session,
    user_id: UUID,
    *,
    limit: int,
    before: HistoryPosition | None = None,
    project_id: UUID | None = None,
    agent_profile_id: UUID | None = None,
    query: str = "",
    agents: Sequence[str] = (),
    archived_only: bool = False,
) -> tuple[list[dict], HistoryPosition | None]:
    """``query`` matches what a History row shows: its name, and its folder too when
    the list isn't one project's."""
    sessions = (
        select(
            AgentInstance.id,
            last_active().label("active_at"),
        )
        .join(AgentType, AgentType.id == AgentInstance.agent_type_id)
        .where(
            AgentInstance.user_id == user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
    )
    if project_id is not None:
        sessions = sessions.where(AgentInstance.project_id == project_id)
    if agent_profile_id is not None:
        sessions = sessions.where(
            AgentInstance.id.in_(
                select(_agent_sessions(user_id, agent_profile_id).c.id)
            )
        )
    if archived_only:
        sessions = sessions.where(AgentInstance.status.in_(CLOSED_STATUSES))
    if agents:
        sessions = sessions.where(AgentType.name.in_(agents))
    words = query.lower().split()
    if words:
        shown = [AgentInstance.name]
        if project_id is None:
            shown.append(AgentInstance.project)
        sessions = sessions.where(_has_every_word(shown, words))

    ranked = sessions.subquery("ranked")
    page = select(ranked.c.id, ranked.c.active_at)
    if before is not None:
        active_at, instance_id = before
        page = page.where(
            tuple_(ranked.c.active_at, ranked.c.id)
            < tuple_(literal(active_at), literal(instance_id))
        )
    found = db.execute(
        page.order_by(ranked.c.active_at.desc(), ranked.c.id.desc()).limit(limit + 1)
    ).all()
    positions: list[HistoryPosition] = [(row.active_at, row.id) for row in found]
    shown_ids = [instance_id for _, instance_id in positions[:limit]]

    rows = {
        row.id: row
        for row in db.execute(
            select(
                AgentInstance.id,
                AgentInstance.name,
                AgentInstance.project,
                AgentInstance.project_id,
                AgentInstance.agent_profile_id,
                AgentInstance.instance_metadata,
                AgentType.name.label("agent_type_name"),
                _is_scheduled().label("is_scheduled"),
            )
            .join(AgentType, AgentType.id == AgentInstance.agent_type_id)
            .where(AgentInstance.id.in_(shown_ids), AgentInstance.user_id == user_id)
        )
    }
    stats = _get_instance_message_stats(
        db, [row.id for row in rows.values() if not row.name]
    )
    items = [
        {
            "id": instance_id,
            "name": rows[instance_id].name,
            "project": rows[instance_id].project,
            "project_id": rows[instance_id].project_id,
            "agent_profile_id": rows[instance_id].agent_profile_id,
            "agent_type_name": rows[instance_id].agent_type_name,
            "latest_message": stats.get(instance_id, {}).get("latest_message"),
            "native_session_id": agent_session_handle(
                rows[instance_id].instance_metadata
            ),
            "is_scheduled": rows[instance_id].is_scheduled,
            "last_active_at": active_at,
        }
        for active_at, instance_id in positions[:limit]
        if instance_id in rows
    ]
    return items, positions[limit - 1] if len(positions) > limit else None


def session_history_agents(db: Session, user_id: UUID) -> list[str]:
    return list(
        db.scalars(
            select(AgentType.name)
            .join(AgentInstance, AgentInstance.agent_type_id == AgentType.id)
            .where(
                AgentInstance.user_id == user_id,
                AgentInstance.status != AgentStatus.DELETED,
            )
            .distinct()
            .order_by(AgentType.name)
        )
    )
