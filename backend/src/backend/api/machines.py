"""Machine and remote session endpoints for web/app clients."""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from protocol.agent_models import visible_entries
from shared.database import (
    Machine,
    MachineAgentModels,
    MachineSpawnRequest,
)
from shared.database.models import User
from shared.database.session import get_db
from shared.database.spawn_requests import queue_spawn_request
from shared.websocket import after_commit, build_machine_update

from ..auth.dependencies import get_current_user
from ..broadcast_bridge import post_broadcast
from ..db import agent_profile_queries
from ..db.automation_queries import pause_automations_on_machine
from ..models import (
    AgentModelEntry,
    MachineAgentModelsResponse,
    MachineListResponse,
    MachineOrderResponse,
    MachineSummary,
    RenameMachineRequest,
    SetMachineOrderRequest,
    SpawnSessionRequest,
    SpawnSessionResponse,
    SpawnRequestSummary,
)

router = APIRouter(tags=["remote-sessions"])
logger = logging.getLogger(__name__)


def _validated_display_name(raw: str | None) -> str:
    """Trim and validate a machine display name (D15).

    Raises ValueError on an empty/whitespace-only or over-long (>255) name;
    the PATCH endpoint translates that into a 400.
    """
    name = (raw or "").strip()
    if not name:
        raise ValueError("Machine name must not be empty")
    if len(name) > 255:
        raise ValueError("Machine name must be 255 characters or fewer")
    return name


def _get_machine_for_user(db: Session, machine_id: str, user_id: UUID) -> Machine:
    try:
        machine_uuid = UUID(machine_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid machine identifier",
        ) from exc

    machine = (
        db.query(Machine)
        .filter(Machine.id == machine_uuid, Machine.user_id == user_id)
        .first()
    )

    if not machine:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Machine not found",
        )

    return machine


def _machine_summary(machine: Machine) -> MachineSummary:
    metadata = (
        machine.machine_metadata if isinstance(machine.machine_metadata, dict) else None
    )
    recent_dirs: list[str] = []
    if metadata and isinstance(metadata.get("recent_directories"), list):
        recent_dirs = [str(item) for item in metadata.get("recent_directories", [])]

    return MachineSummary(
        machine_id=str(machine.id),
        display_name=machine.display_name,
        hostname=machine.hostname,
        platform=machine.platform,
        home_dir=machine.home_dir,
        last_heartbeat_at=machine.last_heartbeat_at,
        metadata=metadata,
        recent_directories=recent_dirs[:10],
        position=machine.position,
    )


@router.get("/machines", response_model=MachineListResponse)
def list_machines_endpoint(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
) -> MachineListResponse:
    # The owner's manual order first (PUT /machines/order), then the machines
    # never ranked, newest first as before, so the list is the order every
    # client shows: the sidebar's Machines view, Settings, the pickers.
    machines = (
        db.query(Machine)
        .filter(Machine.user_id == current_user.id)
        .order_by(Machine.position.asc().nullslast(), Machine.created_at.desc())
        .all()
    )

    return MachineListResponse(
        machines=[_machine_summary(machine) for machine in machines]
    )


@router.put("/machines/order", response_model=MachineOrderResponse)
def set_machine_order_endpoint(
    request: SetMachineOrderRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
) -> MachineOrderResponse:
    """Replace the caller's manual machine order (sidebar drag-and-drop).

    The whole order is rewritten on every call, so a machine left out becomes
    unranked again. Duplicates keep their first slot; an id that isn't one of
    the caller's machines is dropped rather than rejected, so someone else's
    machine stays indistinguishable from a nonexistent one, and a machine
    removed on another device between load and drag doesn't fail the save.
    Returns the ids actually stored, in order.
    """
    owned = set(
        db.scalars(select(Machine.id).where(Machine.user_id == current_user.id))
    )
    kept: list[UUID] = []
    seen: set[UUID] = set()
    for machine_id in request.machine_ids:
        if machine_id in owned and machine_id not in seen:
            seen.add(machine_id)
            kept.append(machine_id)

    # `updated_at` is set to itself, which keeps its onupdate from firing: a
    # rank is how the owner lists the machine, not a change to the machine,
    # and a bumped `updated_at` would push every machine through the
    # WebSocket catch-up fetch again.
    db.execute(
        update(Machine)
        .where(Machine.user_id == current_user.id)
        .values(position=None, updated_at=Machine.updated_at)
        .execution_options(synchronize_session=False)
    )
    for index, machine_id in enumerate(kept):
        db.execute(
            update(Machine)
            .where(Machine.id == machine_id, Machine.user_id == current_user.id)
            .values(position=index, updated_at=Machine.updated_at)
            .execution_options(synchronize_session=False)
        )
    db.commit()
    return MachineOrderResponse(machine_ids=kept)


@router.delete(
    "/machines/{machine_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_machine_endpoint(
    machine_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
) -> Response:
    """Forget a machine (D6). Hard delete: the DB cascades its spawn_requests
    and SET-NULLs its sessions' machine_id (D7), so live sessions survive as
    "machine removed". Its automations are paused and stay, without a machine.
    The machine reappears only if its daemon re-registers.
    """
    machine = _get_machine_for_user(db, machine_id, current_user.id)
    pause_automations_on_machine(db, current_user.id, machine.id)
    db.delete(machine)
    db.commit()
    logger.info("Machine %s removed by user %s", machine_id, current_user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/machines/{machine_id}", response_model=MachineSummary)
def get_machine_endpoint(
    machine_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
) -> MachineSummary:
    """Fetch one machine by id — the deep-link target opened from the session
    info sheet's "Machine" row (D14)."""
    machine = _get_machine_for_user(db, machine_id, current_user.id)
    return _machine_summary(machine)


@router.get(
    "/machines/{machine_id}/agent-models",
    response_model=MachineAgentModelsResponse,
    response_model_exclude_none=True,
)
def get_machine_agent_models_endpoint(
    machine_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
    include_hidden: bool = False,
) -> MachineAgentModelsResponse:
    """Cached available model/mode lists per agent for a machine, so the
    new-session picker can show real lists before a session starts. Populated
    write-on-change from the daemon's model listings and provider probes and
    from each session's own report; empty until one of those has happened on
    this machine.

    Models an agent hides from its own picker are left out unless the client
    asks with ``include_hidden``: a build that predates the ``hidden`` flag
    lists every entry it gets. Models in ``EXCLUDED_MODELS`` (an agent's
    internal ones) are never served."""
    machine = _get_machine_for_user(db, machine_id, current_user.id)
    rows = (
        db.query(MachineAgentModels)
        .filter(MachineAgentModels.machine_id == machine.id)
        .all()
    )
    return MachineAgentModelsResponse(
        agent_models={
            row.agent_type: [
                AgentModelEntry.model_validate(entry)
                for entry in visible_entries(
                    row.agent_type, row.models, include_hidden=include_hidden
                )
            ]
            for row in rows
        },
        agent_modes={
            row.agent_type: row.modes
            for row in rows
            if isinstance(row.modes, list) and row.modes
        },
    )


@router.patch("/machines/{machine_id}", response_model=MachineSummary)
def rename_machine_endpoint(
    machine_id: str,
    request: RenameMachineRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
) -> MachineSummary:
    """Rename a machine (D15) and broadcast `machine-update` so connected
    clients re-render the new name live."""
    machine = _get_machine_for_user(db, machine_id, current_user.id)
    try:
        machine.display_name = _validated_display_name(request.display_name)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    machine.updated_at = datetime.now(timezone.utc)

    db.flush()
    summary = _machine_summary(machine)
    # Snapshot the envelope before commit so the after-commit callback closes
    # over plain data, never an expired ORM row (websocket-migration §2.7).
    payload = build_machine_update(machine)
    user_id_str = str(current_user.id)
    room = f"user:{user_id_str}:user-scoped"
    after_commit(db, lambda: post_broadcast(user_id_str, payload, [room]))
    db.commit()
    return summary


@router.post(
    "/machines/{machine_id}/spawn-requests",
    response_model=SpawnSessionResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_spawn_request_endpoint(
    machine_id: str,
    request: SpawnSessionRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
) -> SpawnSessionResponse:
    machine = _get_machine_for_user(db, machine_id, current_user.id)

    # Resolve the agent profile server-side rather than trusting a client-sent
    # system_prompt: one source of truth, and it is what makes the CLI's
    # `--agent-profile` a one-liner. The config itself still comes from the
    # request — a preset is a shortcut, not a cage, so the user may have tweaked
    # model/effort in the picker after choosing it.
    profile = None
    if request.agent_profile_id is not None:
        # Personal or one of the caller's teams' agents (§3.6).
        profile = agent_profile_queries.get_agent_profile(
            db, current_user.id, request.agent_profile_id, sharing=True
        )
        if profile is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found"
            )
        # Provider is identity, not state: a profile whose agent no longer
        # matches what is being spawned is not this session's agent, so neither
        # its name nor its instructions should follow.
        if profile.agent != (request.agent or "claude"):
            profile = None

    request_metadata = (
        dict(request.metadata) if isinstance(request.metadata, dict) else {}
    )
    # Only forward a prompt if the client actually sent one. Empty/missing
    # means the session starts blank and waits for input — see headless
    # runners' ``initialize()`` and ``machine_daemon._extract_prompt``.
    if request.prompt and request.prompt.strip():
        request_metadata["prompt"] = request.prompt
    else:
        request_metadata.pop("prompt", None)

    # Always server-set: drop anything the client sent under this key so a stale
    # or hand-crafted value can't outlive the profile it came from.
    request_metadata.pop("system_prompt", None)
    if profile is not None and (profile.system_prompt or "").strip():
        request_metadata["system_prompt"] = profile.system_prompt

    # Shared with the agent-facing twin in `servers.api.routers` so the two
    # cannot drift again — that drift is what left CLI/agent-started sessions
    # without a `machine_id` (shared/database/spawn_requests.py).
    instance, spawn_request = queue_spawn_request(
        db,
        user_id=current_user.id,
        machine=machine,
        agent=(request.agent or "claude"),
        directory=request.directory,
        request_metadata=request_metadata,
        name=request.metadata.get("name")
        if isinstance(request.metadata, dict)
        else None,
        agent_profile_id=profile.id if profile else None,
    )

    machine.last_heartbeat_at = machine.last_heartbeat_at or datetime.now(timezone.utc)
    machine.updated_at = datetime.now(timezone.utc)

    # Snapshot the ids before commit — ORM attribute access is unsafe after
    # commit when expire_on_commit is on (§2.7).
    spawn_request_id_str = str(spawn_request.id)
    agent_instance_id_str = str(instance.id)
    db.commit()

    logger.info(
        "Spawn request %s queued for machine %s", spawn_request_id_str, machine_id
    )
    return SpawnSessionResponse(
        request_id=spawn_request_id_str,
        agent_instance_id=agent_instance_id_str,
    )


@router.get(
    "/machines/{machine_id}/spawn-requests/{request_id}",
    response_model=SpawnRequestSummary,
)
def get_spawn_request_endpoint(
    machine_id: str,
    request_id: str,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
) -> SpawnRequestSummary:
    """Get details of a specific spawn request."""
    machine = _get_machine_for_user(db, machine_id, current_user.id)

    try:
        request_uuid = UUID(request_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid spawn request identifier",
        ) from exc

    spawn_request = (
        db.query(MachineSpawnRequest)
        .filter(
            MachineSpawnRequest.id == request_uuid,
            MachineSpawnRequest.machine_id == machine.id,
        )
        .first()
    )

    if not spawn_request:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Spawn request not found",
        )

    return SpawnRequestSummary(
        request_id=str(spawn_request.id),
        machine_id=str(spawn_request.machine_id),
        directory=spawn_request.directory,
        agent=spawn_request.agent,
        status=spawn_request.status,
        message=spawn_request.message,
        agent_instance_id=str(spawn_request.agent_instance_id)
        if spawn_request.agent_instance_id
        else None,
        created_at=spawn_request.created_at,
        claimed_at=spawn_request.claimed_at,
        completed_at=spawn_request.completed_at,
        metadata=spawn_request.request_metadata,
    )
