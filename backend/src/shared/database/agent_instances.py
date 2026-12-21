"""Shared helpers for creating agent instances."""

from __future__ import annotations

from typing import Optional
from uuid import UUID, uuid4

from sqlalchemy.orm import Session

from protocol.self_archive import ARCHIVE_AFTER_TURN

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


def archive_after_turn_requested(instance: AgentInstance) -> bool:
    metadata = instance.instance_metadata
    return isinstance(metadata, dict) and metadata.get(ARCHIVE_AFTER_TURN) is True


def withdraw_archive_after_turn(instance: AgentInstance) -> None:
    metadata = instance.instance_metadata
    if not isinstance(metadata, dict) or ARCHIVE_AFTER_TURN not in metadata:
        return
    remaining = {k: v for k, v in metadata.items() if k != ARCHIVE_AFTER_TURN}
    instance.instance_metadata = remaining or None


def request_archive_after_turn(instance: AgentInstance) -> None:
    metadata = instance.instance_metadata
    current = metadata if isinstance(metadata, dict) else {}
    instance.instance_metadata = {**current, ARCHIVE_AFTER_TURN: True}
