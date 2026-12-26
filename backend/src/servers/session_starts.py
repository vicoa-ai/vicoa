"""Starting a session from another one: who may, how many, and what it is told."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.orm import Session, joinedload

from protocol.session_messages import format_session_message
from protocol.started_sessions import WORKTREE, WORKTREE_REQUEST_CAPABILITY
from protocol.system_prompt import SYSTEM_PROMPT_CAPABILITY
from servers.scheduler.task_dispatcher import brief_for_resume_blocking
from servers.shared.db.queries import resolve_spawn_agent_profile
from shared.config.settings import settings
from shared.database.enums import AgentStatus
from shared.database.models import AgentInstance, Machine
from shared.database.session import SessionLocal
from shared.database.session_runs import lock_run, running_count, starter_of
from shared.session_resume import resume_agent_slug
from shared.started_session_prompt import join_instructions, started_session_brief


class StartRefused(Exception):
    """Why this session can't be started, for the caller to read."""


def starter_for(db: Session, user_id: UUID, starter_id: UUID) -> AgentInstance | None:
    return (
        db.query(AgentInstance)
        .filter(
            AgentInstance.id == starter_id,
            AgentInstance.user_id == user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
        .first()
    )


def claim_place_in_run(db: Session, starter: AgentInstance) -> None:
    """Holds the run until the caller's transaction ends, so that the next start
    counts the new session."""
    running = running_count(db, lock_run(db, starter))
    if running >= settings.session_run_max_running:
        raise StartRefused(
            f"{running} sessions of this run are already running. "
            "Start this one when one of them finishes."
        )


def brief_new_session(
    request_metadata: dict, starter: AgentInstance, machine: Machine
) -> None:
    """Changes ``request_metadata``, which the new session's daemon receives."""
    brief = started_session_brief(starter.id, starter.name)
    prompt = request_metadata.get("prompt")
    if _capable(machine, SYSTEM_PROMPT_CAPABILITY):
        request_metadata["system_prompt"] = join_instructions(
            request_metadata.get("system_prompt"), brief
        )
    elif prompt:
        # This daemon drops instructions without a word.
        prompt = f"{brief}\n\n---\n\n{prompt}"
    if prompt:
        request_metadata["prompt"] = format_session_message(
            str(starter.id), starter.name, prompt
        )


def check_worktree_request(request_metadata: dict, machine: Machine) -> None:
    worktree = request_metadata.get(WORKTREE)
    if not isinstance(worktree, dict) or worktree.get("new") is not True:
        return
    if not _capable(machine, WORKTREE_REQUEST_CAPABILITY):
        raise StartRefused(
            f"The Vicoa CLI on {machine.display_name or 'that machine'} is too "
            "old to start a session in a new worktree. Update it there, or "
            "start in a worktree that already exists."
        )


def _capable(machine: Machine, capability: str) -> bool:
    metadata = machine.machine_metadata
    capabilities = metadata.get("capabilities") if isinstance(metadata, dict) else None
    return isinstance(capabilities, list) and capability in capabilities


def resume_briefs_blocking(user_id: UUID, session_id: UUID) -> str | None:
    """What Vicoa itself told a session when it started, for a relaunch of its
    agent: the task brief, and who started it."""
    with SessionLocal() as db:
        session = starter_for(db, user_id, session_id)
        starter = starter_of(db, session) if session is not None else None
        starter_brief = (
            started_session_brief(starter.id, starter.name) if starter else None
        )
    return join_instructions(
        brief_for_resume_blocking(user_id, session_id), starter_brief
    )


def resume_instructions_blocking(user_id: UUID, session_id: UUID) -> str | None:
    """The agent profile's instructions, then the briefs: for a resume that
    doesn't name the profile itself."""
    with SessionLocal() as db:
        session = (
            db.query(AgentInstance)
            .options(joinedload(AgentInstance.agent_type))
            .filter(AgentInstance.id == session_id, AgentInstance.user_id == user_id)
            .first()
        )
        if session is None:
            return None
        profile_id = session.agent_profile_id
        agent = resume_agent_slug(session.session_config, session.agent_type.name)
    profile = (
        resolve_spawn_agent_profile(str(user_id), str(profile_id))
        if profile_id is not None
        else None
    )
    return join_instructions(
        profile["system_prompt"] if profile and profile["agent"] == agent else None,
        resume_briefs_blocking(user_id, session_id),
    )


def resumed_session_id(spawn_params: dict) -> UUID | None:
    resume = spawn_params.get("resume")
    raw_id = resume.get("agent_instance_id") if isinstance(resume, dict) else None
    try:
        return UUID(raw_id) if isinstance(raw_id, str) else None
    except ValueError:
        return None
