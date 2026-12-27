"""Shared helpers for creating agent instances."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional
from uuid import UUID, uuid4

from sqlalchemy.orm import Session

from protocol.self_archive import ARCHIVE_AFTER_TURN, SELF_ARCHIVED
from protocol.started_sessions import (
    OPEN_PROMPT,
    QUIET_TURN_END,
    RUNNER_EXITED,
    STOPPED_WITH_STARTER_AT,
    WAITING_ON_SESSIONS,
)

from .enums import AgentStatus
from .models import AgentInstance, AgentType


def _normalize_agent_name(name: str) -> str:
    return name.strip().lower()


def get_or_create_agent_type(
    db: Session,
    user_id: UUID,
    agent_name: str,
) -> AgentType:
    """Fetch an existing agent type or create a new one for the given user."""

    normalized_name = _normalize_agent_name(agent_name)
    agent_type = (
        db.query(AgentType)
        .filter(
            AgentType.user_id == user_id,
            AgentType.name == normalized_name,
            AgentType.is_deleted.is_(False),
        )
        .first()
    )
    if agent_type:
        return agent_type

    agent_type = AgentType(
        user_id=user_id,
        name=normalized_name,
        is_active=True,
        is_deleted=False,
    )
    db.add(agent_type)
    db.flush()
    return agent_type


def create_agent_instance(
    db: Session,
    user_id: UUID,
    *,
    agent_name: str,
    instance_id: Optional[UUID] = None,
    name: Optional[str] = None,
    instance_metadata: Optional[dict] = None,
    project: Optional[str] = None,
    project_id: Optional[UUID] = None,
    home_dir: Optional[str] = None,
    machine_id: Optional[UUID] = None,
    status: AgentStatus = AgentStatus.ACTIVE,
    session_config: Optional[dict] = None,
    agent_profile_id: Optional[UUID] = None,
) -> AgentInstance:
    """Create and persist an agent instance with optional relay metadata."""

    agent_type = get_or_create_agent_type(db, user_id, agent_name)
    final_id = instance_id or uuid4()

    metadata_payload = None
    if instance_metadata:
        metadata_payload = dict(instance_metadata)

    session_config_payload = dict(session_config) if session_config else None

    instance = AgentInstance(
        id=final_id,
        user_id=user_id,
        agent_type_id=agent_type.id,
        name=name,
        status=status,
        instance_metadata=metadata_payload,
        project=project,
        project_id=project_id,
        home_dir=home_dir,
        machine_id=machine_id,
        session_config=session_config_payload,
        agent_profile_id=agent_profile_id,
    )
    db.add(instance)
    db.flush()
    return instance


def _set_metadata(instance: AgentInstance, changes: dict[str, object]) -> None:
    """Change these ``instance_metadata`` keys; ``None`` removes one."""
    metadata = instance.instance_metadata
    current = metadata if isinstance(metadata, dict) else {}
    changed = {
        key: value
        for key, value in {**current, **changes}.items()
        if key not in changes or value is not None
    }
    if changed != current:
        instance.instance_metadata = changed or None


def archive_after_turn_requested(instance: AgentInstance) -> bool:
    metadata = instance.instance_metadata
    return isinstance(metadata, dict) and metadata.get(ARCHIVE_AFTER_TURN) is True


def request_archive_after_turn(instance: AgentInstance) -> None:
    _set_metadata(instance, {ARCHIVE_AFTER_TURN: True})


def withdraw_archive_after_turn(instance: AgentInstance) -> None:
    _set_metadata(
        instance,
        {ARCHIVE_AFTER_TURN: None, SELF_ARCHIVED: None, RUNNER_EXITED: None},
    )


def note_archived_itself(instance: AgentInstance) -> None:
    _set_metadata(instance, {ARCHIVE_AFTER_TURN: None, SELF_ARCHIVED: True})


def note_runner_exited(instance: AgentInstance) -> None:
    _set_metadata(instance, {RUNNER_EXITED: True})


def lock_for_metadata(db: Session, instance: AgentInstance) -> None:
    """Lock and reload the row before changing one ``instance_metadata`` key:
    the whole column is written back, so a concurrent change to another key
    would be lost."""
    db.flush()
    db.refresh(instance, with_for_update={"of": AgentInstance})


def note_open_prompt(instance: AgentInstance, message_id: UUID) -> None:
    """A turn end sets ``requires_user_input`` on a message too, so the messages
    alone don't say whether the agent is waiting or idle."""
    _set_metadata(instance, {OPEN_PROMPT: str(message_id), QUIET_TURN_END: None})


def forget_open_prompt(instance: AgentInstance) -> None:
    _set_metadata(instance, {OPEN_PROMPT: None})


def note_turn_end(instance: AgentInstance, *, quiet: bool, waiting: bool) -> None:
    _set_metadata(
        instance,
        {QUIET_TURN_END: quiet or None, WAITING_ON_SESSIONS: waiting or None},
    )


def forget_quiet_turn_end(instance: AgentInstance) -> None:
    _set_metadata(instance, {QUIET_TURN_END: None})


def note_stopped_with_starter(instance: AgentInstance) -> None:
    now = datetime.now(timezone.utc).isoformat()
    _set_metadata(instance, {STOPPED_WITH_STARTER_AT: now})


def stopped_with_starter_at(instance: AgentInstance) -> datetime | None:
    """In UTC without saying so, like the columns it is compared with."""
    metadata = instance.instance_metadata
    noted = (
        metadata.get(STOPPED_WITH_STARTER_AT) if isinstance(metadata, dict) else None
    )
    try:
        at = datetime.fromisoformat(noted) if isinstance(noted, str) else None
    except ValueError:
        return None
    return at.astimezone(timezone.utc).replace(tzinfo=None) if at else None


def noted_prompt_id(instance: AgentInstance) -> UUID | None:
    """The last prompt noted; it may have been answered since."""
    metadata = instance.instance_metadata
    noted = metadata.get(OPEN_PROMPT) if isinstance(metadata, dict) else None
    try:
        return UUID(noted) if isinstance(noted, str) else None
    except ValueError:
        return None
