"""DB queries for scheduled automations (automation-scheduled-tasks plan §v1).

All queries are user-scoped. `next_run_at` is computed here (not in the router)
from the schedule fields so create/update and the server-side scheduler agree on
one clock. History rows (`automation_runs`) are written by `record_run` — from the
manual "run now" path — and by the server scheduler directly.

Everything that writes, and `list_automations` / `get_automation`, is the
author's alone — the servers router (CLI, agent tools) reuses exactly those.
The dashboard additionally *reads* collaborators' automations through the
project their folder files them under (`list_project_automations`,
`get_visible_automation`; collaboration §10.6), and a project share link
carrying `automations` reads them all (`automations_filed_in`).

Lists come back in the caller's own order (`automation_positions`, written by
`set_automation_order` when they drag a row): automations they have not ranked
first, newest first, then the ranked ones.
"""

# `timezone` is aliased because create/update take a `timezone: str` parameter
# that would otherwise shadow datetime.timezone.
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timezone as dt_timezone
from uuid import UUID

from sqlalchemy import Select, exists, or_, select, update
from sqlalchemy.orm import Session

from shared import access, limits
from shared.access import Role
from shared.agent_profile_resolution import usable_profile_filter
from shared.database import (
    AgentInstance,
    Automation,
    AutomationPosition,
    AutomationRun,
    Machine,
)
from shared.database.agent_chat_models import AgentChat
from shared.database.agent_profile_models import AgentProfile
from shared.database.enums import AgentStatus
from shared.database.project_matching import resolve_automation_project_ids
from shared.database.task_models import Project, ProjectDirectory
from shared.scheduling import compute_next_run, is_valid_frequency
from shared.session_resume import expand_project_path, resume_agent_slug

# Schedule-DEFINING fields that, when changed, force a `next_run_at` recompute
# (and re-anchor interval schedules). `enabled` is deliberately excluded —
# pause/resume must preserve the fire time.
_SCHEDULE_FIELDS = {
    "schedule_kind",
    "frequency",
    "timezone",
    "run_at",
}

# What an automation running in a session takes from it rather than from the
# request (see `_session_target`).
_SESSION_SUPPLIED_FIELDS = (
    "machine_id",
    "directory",
    "worktree",
    "session_config",
    "agent_profile_id",
)


def _as_utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=dt_timezone.utc)


class MachineNotFoundError(Exception):
    """Raised when the referenced machine doesn't exist or isn't the user's."""


class InvalidScheduleError(Exception):
    """Raised when the schedule fields are inconsistent (400)."""


class AgentProfileNotFoundError(Exception):
    """The referenced agent isn't one the automation's owner may run."""


def _require_usable_profile(db: Session, user_id: UUID, profile_id: UUID) -> None:
    """An automation may only reference an agent its owner can run — their
    own, or one of their teams' (§3.6). The dispatcher re-checks at every run
    (a membership can end); this is the up-front refusal."""
    found = db.execute(
        select(AgentProfile.id).where(
            AgentProfile.id == profile_id, usable_profile_filter(user_id)
        )
    ).first()
    if found is None:
        raise AgentProfileNotFoundError("Agent not found")


class AutomationNotFoundError(Exception):
    """Raised when recording a run against a missing/foreign automation (404)."""


class SessionNotFoundError(Exception):
    """The target session doesn't exist, was deleted, or isn't the user's (404)."""


class MachineRequiredError(Exception):
    """Switching on an automation whose machine was removed (400)."""


class SessionNotResumableError(Exception):
    """The target session has no machine or folder to relaunch it in (400)."""


def _get_machine(db: Session, user_id: UUID, machine_id: UUID) -> Machine | None:
    return (
        db.query(Machine)
        .filter(Machine.id == machine_id, Machine.user_id == user_id)
        .first()
    )


def _session_target(db: Session, user_id: UUID, instance_id: UUID) -> dict:
    """The fields an automation running in `instance_id` snapshots from it.

    Only the author's own session: the scheduler acts as the author, and the
    agent-facing side stays owner-only. A session with no machine or folder
    (a legacy terminal session) could never be resumed, so it is refused here
    rather than failing at 3am."""
    instance = (
        db.query(AgentInstance)
        .filter(
            AgentInstance.id == instance_id,
            AgentInstance.user_id == user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
        .first()
    )
    if instance is None:
        raise SessionNotFoundError("Session not found")
    if instance.machine_id is None or not instance.project:
        raise SessionNotResumableError(
            "This session has no computer or folder recorded, so it cannot run automations"
        )
    config = dict(instance.session_config or {})
    config["agent"] = resume_agent_slug(
        instance.session_config, instance.agent_type.name
    )
    return {
        "agent_instance_id": instance.id,
        "machine_id": instance.machine_id,
        "directory": expand_project_path(instance.project, instance.home_dir),
        "session_config": config,
        "worktree": None,
        "agent_profile_id": None,
    }


def session_names(
    db: Session, automations: Sequence[Automation]
) -> dict[UUID, str | None]:
    """Name of the session each automation runs in, keyed by automation id,
    for the ones that run in a session. One query for the whole list."""
    targets = {a.id: a.agent_instance_id for a in automations if a.agent_instance_id}
    if not targets:
        return {}
    names: dict[UUID, str | None] = {
        row.id: row.name
        for row in db.query(AgentInstance.id, AgentInstance.name).filter(
            AgentInstance.id.in_(set(targets.values()))
        )
    }
    return {automation_id: names.get(iid) for automation_id, iid in targets.items()}


def _resolve_next_run_at(
    *,
    schedule_kind: str,
    frequency: dict | None,
    timezone_name: str,
    run_at: datetime | None,
    anchor: datetime | None,
) -> datetime | None:
    """Validate the schedule and compute the next absolute UTC fire time.

    Independent of `enabled`: a paused automation keeps its `next_run_at` so it
    resumes cleanly (the sweep gates on `enabled` separately). Pausing/resuming
    therefore does NOT recompute — only a change to a schedule-defining field
    does — which is what lets a one-time automation (whose only record of *when*
    is `next_run_at`) survive a pause/resume round-trip."""
    if schedule_kind not in ("once", "recurring"):
        raise InvalidScheduleError("schedule_kind must be 'once' or 'recurring'")
    if schedule_kind == "once":
        if run_at is None:
            raise InvalidScheduleError("run_at is required for a one-time schedule")
        return _as_utc(run_at)
    # recurring
    if not is_valid_frequency(frequency):
        raise InvalidScheduleError("a valid `frequency` is required for recurring")
    return compute_next_run(frequency, tz_name=timezone_name, anchor=anchor)


def list_automations(db: Session, user_id: UUID) -> list[Automation]:
    """The user's own automations, in their order (see the module docstring)."""
    return (
        db.query(Automation)
        .outerjoin(
            AutomationPosition,
            (AutomationPosition.automation_id == Automation.id)
            & (AutomationPosition.user_id == user_id),
        )
        .filter(Automation.user_id == user_id)
        .order_by(
            AutomationPosition.position.asc().nullsfirst(),
            Automation.created_at.desc(),
        )
        .all()
    )


def get_automation(
    db: Session, user_id: UUID, automation_id: UUID
) -> Automation | None:
    return (
        db.query(Automation)
        .filter(Automation.id == automation_id, Automation.user_id == user_id)
        .first()
    )


@dataclass(frozen=True)
class VisibleAutomation:
    """An automation and the caller's standing on it. `project_id` is the
    project it is filed under when the lookup already knows it (None = not
    resolved yet, or filed nowhere); the router resolves the rest in one batch."""

    automation: Automation
    role: Role
    project_id: UUID | None = None


def _filed_in(
    db: Session, project_ids: Select[tuple[UUID]] | list[UUID]
) -> list[tuple[Automation, UUID]]:
    """Every automation filed under one of `project_ids`, whoever wrote it,
    newest first, with the project it is filed under. Candidates are narrowed
    in SQL to authors with a folder linked to one of the projects on the
    automation's machine; the exact folder → project answer (a deeper link may
    claim it for another project) is `resolve_automation_project_ids`."""
    wanted = (
        set(project_ids)
        if isinstance(project_ids, list)
        else {row[0] for row in db.execute(project_ids).all()}
    )
    if not wanted:
        return []
    candidates = (
        db.query(Automation)
        .filter(
            exists().where(
                ProjectDirectory.user_id == Automation.user_id,
                ProjectDirectory.machine_id == Automation.machine_id,
                ProjectDirectory.project_id.in_(wanted),
            )
        )
        .order_by(Automation.created_at.desc())
        .all()
    )
    resolved = resolve_automation_project_ids(db, candidates)
    return [
        (a, project_id)
        for a in candidates
        if (project_id := resolved.get(a.id)) is not None and project_id in wanted
    ]


def list_project_automations(
    db: Session, user_id: UUID, project_id: UUID
) -> list[VisibleAutomation]:
    """The automations filed in one project that `user_id` can see: their own,
    and — when their standing covers the project's `automations` scope —
    everyone else's, read-only (`access.foreign_automation_role`). A project
    the caller cannot see yields only their own rows, which is none: their
    automations cannot be filed under a project they lost."""
    foreign_role = access.foreign_automation_role(
        access.project_access(db, user_id, project_id)
    )
    out: list[VisibleAutomation] = []
    for automation, pid in _filed_in(db, [project_id]):
        if automation.user_id == user_id:
            out.append(VisibleAutomation(automation, "owner", pid))
        elif foreign_role is not None:
            out.append(VisibleAutomation(automation, foreign_role, pid))
    return _in_viewer_order(db, user_id, out)


def list_visible_automations(db: Session, user_id: UUID) -> list[VisibleAutomation]:
    """Everything `user_id` can see: all their own automations (filed anywhere
    or nowhere), then collaborators' ones in every project whose standing
    covers its `automations` scope, read-only. The dashboard groups them by
    project."""
    own = [VisibleAutomation(a, "owner") for a in list_automations(db, user_id)]
    projects = access.visible_project_select(
        user_id, scope="all", grant_scope="automations"
    )
    foreign = [(a, pid) for a, pid in _filed_in(db, projects) if a.user_id != user_id]
    if not foreign:
        return own  # already in the caller's order
    standings = access.project_accesses(
        db,
        user_id,
        db.query(Project).filter(Project.id.in_({pid for _, pid in foreign})).all(),
    )
    for automation, pid in foreign:
        role = access.foreign_automation_role(standings.get(pid))
        if role is not None:
            own.append(VisibleAutomation(automation, role, pid))
    return _in_viewer_order(db, user_id, own)


def _in_viewer_order(
    db: Session, user_id: UUID, visibles: list[VisibleAutomation]
) -> list[VisibleAutomation]:
    """`visibles` in the caller's order: unranked newest first, then ranked.
    The SQL `list_automations` sorts the same way for the author-only list."""
    ids = [v.automation.id for v in visibles]
    positions: dict[UUID, int] = (
        {
            automation_id: position
            for automation_id, position in db.execute(
                select(
                    AutomationPosition.automation_id, AutomationPosition.position
                ).where(
                    AutomationPosition.user_id == user_id,
                    AutomationPosition.automation_id.in_(ids),
                )
            )
        }
        if ids
        else {}
    )
    unranked = [v for v in visibles if v.automation.id not in positions]
    ranked = [v for v in visibles if v.automation.id in positions]
    unranked.sort(key=lambda v: v.automation.created_at, reverse=True)
    ranked.sort(key=lambda v: positions[v.automation.id])
    return unranked + ranked


def set_automation_order(
    db: Session, user_id: UUID, automation_ids: Sequence[UUID]
) -> list[UUID]:
    """Replace the caller's manual automation order with `automation_ids`.

    Same contract as `task_queries.set_project_order`: the client sends the
    full list it renders and the whole order is rewritten, so an automation
    left out becomes unranked (and sorts on top again). Duplicates keep their
    first slot; ids the caller cannot see are dropped rather than rejected, so
    an invisible automation stays indistinguishable from a missing one and one
    deleted elsewhere between load and drag doesn't fail the save. Any
    automation the caller can see may be ranked, a collaborator's included:
    the order is the caller's view only. Returns the ids stored, in order.
    """
    visible = {v.automation.id for v in list_visible_automations(db, user_id)}
    kept: list[UUID] = []
    seen: set[UUID] = set()
    for automation_id in automation_ids:
        if automation_id in seen or automation_id not in visible:
            continue
        seen.add(automation_id)
        kept.append(automation_id)

    db.query(AutomationPosition).filter(AutomationPosition.user_id == user_id).delete(
        synchronize_session=False
    )
    db.add_all(
        AutomationPosition(user_id=user_id, automation_id=automation_id, position=index)
        for index, automation_id in enumerate(kept)
    )
    db.commit()
    return kept


def automations_filed_in(db: Session, project_id: UUID) -> list[Automation]:
    """Every automation filed in the project, for a share link that carries
    them. The caller (the link) has already been resolved; no user lens."""
    return [automation for automation, _ in _filed_in(db, [project_id])]


def get_visible_automation(
    db: Session, user_id: UUID, automation_id: UUID
) -> VisibleAutomation | None:
    """The automation with the caller's standing on it, or None when it is
    invisible to them (which the router answers with the same 404 as a missing
    id). The author is `owner`; anyone else resolves through the project the
    automation's folder files it under."""
    automation = db.get(Automation, automation_id)
    if automation is None:
        return None
    if automation.user_id == user_id:
        return VisibleAutomation(automation, "owner")
    project_id = resolve_automation_project_ids(db, [automation]).get(automation.id)
    if project_id is None:
        return None
    role = access.foreign_automation_role(
        access.project_access(db, user_id, project_id)
    )
    if role is None:
        return None
    return VisibleAutomation(automation, role, project_id)


def automation_for_instance(db: Session, instance_id: UUID) -> Automation | None:
    """The automation whose run started this session, if one did, else one
    that runs in it. Runs link their session only once it has registered (see
    `record_run`), so a run that fired but never linked leaves its session
    looking hand-started. A run of an automation that targets this session
    links it too, but did not start it."""
    started = (
        db.query(Automation)
        .join(AutomationRun, AutomationRun.automation_id == Automation.id)
        .filter(
            AutomationRun.agent_instance_id == instance_id,
            # A run is its author's, and so is the session it started.
            AutomationRun.user_id == Automation.user_id,
            Automation.agent_instance_id.is_distinct_from(instance_id),
        )
        .order_by(AutomationRun.fired_at.asc())
        .first()
    )
    if started is not None:
        return started
    return (
        db.query(Automation)
        .join(AgentInstance, AgentInstance.id == Automation.agent_instance_id)
        .filter(
            Automation.agent_instance_id == instance_id,
            Automation.user_id == AgentInstance.user_id,
        )
        .order_by(Automation.created_at.asc())
        .first()
    )


def create_automation(
    db: Session,
    user_id: UUID,
    *,
    title: str,
    prompt: str,
    machine_id: UUID | None = None,
    directory: str | None = None,
    worktree: dict | None = None,
    session_config: dict | None = None,
    agent_profile_id: UUID | None = None,
    agent_instance_id: UUID | None = None,
    schedule_kind: str,
    frequency: dict | None = None,
    timezone: str = "UTC",
    run_at: datetime | None = None,
    enabled: bool = True,
) -> Automation:
    """`agent_instance_id` makes every run continue that session; the session
    then supplies machine, folder and agent, and any sent alongside are
    ignored. Without it all three are required (the request model enforces it)."""
    if agent_instance_id is not None:
        target = _session_target(db, user_id, agent_instance_id)
        machine_id = target["machine_id"]
        directory = target["directory"]
        session_config = target["session_config"]
        worktree = None
        agent_profile_id = None
    if machine_id is None or directory is None or session_config is None:
        raise ValueError("machine_id, directory and session_config are required")
    if _get_machine(db, user_id, machine_id) is None:
        raise MachineNotFoundError("Machine not found")
    if agent_profile_id is not None:
        _require_usable_profile(db, user_id, agent_profile_id)

    # Metered here, in the query layer, rather than in a router: the dashboard
    # (`backend.api.automations`) and the CLI (`servers.api.automations`) both
    # land on this function, so one check covers both and they cannot drift.
    # Enabling/disabling an automation is deliberately NOT metered — the cap is
    # on how many exist, so pausing one never becomes a way to dodge it, and
    # resuming one is never refused.
    limits.check_limit(db, user_id, limits.RESOURCE_AUTOMATIONS)

    # Anchor interval schedules ("every N …") to creation time.
    anchor_at = datetime.now(dt_timezone.utc)
    next_run_at = _resolve_next_run_at(
        schedule_kind=schedule_kind,
        frequency=frequency,
        timezone_name=timezone,
        run_at=run_at,
        anchor=anchor_at,
    )

    automation = Automation(
        user_id=user_id,
        title=title,
        prompt=prompt,
        machine_id=machine_id,
        directory=directory,
        worktree=worktree,
        session_config=session_config,
        agent_profile_id=agent_profile_id,
        agent_instance_id=agent_instance_id,
        schedule_kind=schedule_kind,
        frequency=frequency,
        timezone=timezone,
        anchor_at=anchor_at,
        next_run_at=next_run_at,
        enabled=enabled,
    )
    db.add(automation)
    db.commit()
    return automation


def update_automation(
    db: Session, user_id: UUID, automation_id: UUID, fields: dict
) -> Automation | None:
    """Apply the explicitly-sent PATCH fields; recompute next_run_at only when a
    schedule-DEFINING field changes. `run_at` is transient (one-time only) — it
    feeds the recompute but isn't a stored column. Toggling `enabled` alone
    (pause/resume) deliberately does NOT recompute, so a one-time automation
    keeps its stored fire time across a pause.

    A client that loaded a one-time automation before it ran sends a new time
    without `enabled`, and sends the old time back with any other edit. So for
    one that has fired, unless `enabled` is sent, a future time switches it on
    and a past one is dropped."""
    automation = get_automation(db, user_id, automation_id)
    if automation is None:
        return None
    was_enabled = automation.enabled
    already_fired = (
        automation.schedule_kind == "once" and automation.next_run_at is None
    )

    # Pointing at a session (re)takes its snapshot; clearing the target leaves
    # the snapshot as the new-session config unless the PATCH replaces it. While
    # a session is the target, it alone decides where and how runs happen.
    target_id = fields.pop("agent_instance_id", automation.agent_instance_id)
    if target_id is not None:
        for key in _SESSION_SUPPLIED_FIELDS:
            fields.pop(key, None)
        switching_on = bool(fields.get("enabled")) and not was_enabled
        if target_id != automation.agent_instance_id or (
            switching_on and automation.machine_id is None
        ):
            for key, value in _session_target(db, user_id, target_id).items():
                setattr(automation, key, value)
    else:
        automation.agent_instance_id = None

    if "machine_id" in fields:
        machine_id = fields.pop("machine_id")
        if _get_machine(db, user_id, machine_id) is None:
            raise MachineNotFoundError("Machine not found")
        automation.machine_id = machine_id
    if fields.get("agent_profile_id") is not None:
        _require_usable_profile(db, user_id, fields["agent_profile_id"])

    # Decide whether to recompute BEFORE popping run_at, so a PATCH that sends
    # only run_at still triggers it.
    schedule_touched = bool(_SCHEDULE_FIELDS & set(fields))
    run_at = fields.pop("run_at", None)

    for key in (
        "title",
        "prompt",
        "directory",
        "worktree",
        "session_config",
        "agent_profile_id",
        "schedule_kind",
        "frequency",
        "timezone",
        "enabled",
    ):
        if key in fields:
            setattr(automation, key, fields[key])

    if schedule_touched:
        # Re-anchor interval schedules to the edit so "every N" counts from now.
        now = datetime.now(dt_timezone.utc)
        next_run_at = _resolve_next_run_at(
            schedule_kind=automation.schedule_kind,
            frequency=automation.frequency,
            timezone_name=automation.timezone,
            run_at=run_at,
            anchor=now,
        )
        if already_fired and "enabled" not in fields:
            if next_run_at is not None and next_run_at > now:
                automation.enabled = True
            else:
                next_run_at = None
        automation.anchor_at = now
        automation.next_run_at = next_run_at

    if automation.enabled and not was_enabled and automation.machine_id is None:
        raise MachineRequiredError(
            "This automation has no machine to run on. Choose one first."
        )

    db.commit()
    return automation


def pause_automations_on_machine(db: Session, user_id: UUID, machine_id: UUID) -> None:
    """Call before deleting the machine, which clears their `machine_id`. Leaves
    the commit to the caller."""
    db.execute(
        update(Automation)
        .where(Automation.user_id == user_id, Automation.machine_id == machine_id)
        .values(enabled=False)
        .execution_options(synchronize_session=False)
    )


def pause_automations_of_agent(db: Session, agent_profile_id: UUID) -> int:
    """Call before deleting the agent, which clears their `agent_profile_id`.
    Pauses what runs as it or in a chat with it, for everyone on its team, and
    returns how many were on. Leaves the commit to the caller."""
    chats = select(AgentChat.agent_instance_id).where(
        AgentChat.agent_profile_id == agent_profile_id,
        AgentChat.agent_instance_id.is_not(None),
    )
    paused = db.scalars(
        update(Automation)
        .where(
            Automation.enabled.is_(True),
            or_(
                Automation.agent_profile_id == agent_profile_id,
                Automation.agent_instance_id.in_(chats),
            ),
        )
        .values(enabled=False)
        .returning(Automation.id)
        .execution_options(synchronize_session=False)
    )
    return len(paused.all())


def delete_automation(db: Session, user_id: UUID, automation_id: UUID) -> bool:
    automation = get_automation(db, user_id, automation_id)
    if automation is None:
        return False
    db.delete(automation)
    db.commit()
    return True


def list_runs(
    db: Session, user_id: UUID, automation_id: UUID, limit: int = 50
) -> list[AutomationRun]:
    if get_automation(db, user_id, automation_id) is None:
        raise AutomationNotFoundError("Automation not found")
    return (
        db.query(AutomationRun)
        .filter(
            AutomationRun.automation_id == automation_id,
            AutomationRun.user_id == user_id,
        )
        .order_by(AutomationRun.fired_at.desc())
        .limit(limit)
        .all()
    )


def record_run(
    db: Session,
    user_id: UUID,
    automation_id: UUID,
    *,
    status: str,
    agent_instance_id: UUID | None = None,
    detail: str | None = None,
    planned_at: datetime | None = None,
) -> AutomationRun:
    """Record a manual ("run now") dispatch outcome and stamp last-run status.

    The scheduler writes its own runs directly (it lives in the `server` process);
    this path serves the web's client-side spawn, which reports what it observed."""
    if get_automation(db, user_id, automation_id) is None:
        raise AutomationNotFoundError("Automation not found")

    # The spawn RPC returns before the agent self-registers, so the reported
    # instance may not have an agent_instances row yet. Link only if it exists
    # (the FK would otherwise reject the insert); a missing link is fine.
    linked_instance_id = agent_instance_id
    if linked_instance_id is not None:
        exists = (
            db.query(AgentInstance.id)
            .filter(
                AgentInstance.id == linked_instance_id,
                AgentInstance.user_id == user_id,
            )
            .first()
        )
        if exists is None:
            linked_instance_id = None

    now = datetime.now(dt_timezone.utc)
    run = AutomationRun(
        automation_id=automation_id,
        user_id=user_id,
        agent_instance_id=linked_instance_id,
        planned_at=planned_at,
        fired_at=now,
        status=status,
        detail=detail,
    )
    db.add(run)
    db.query(Automation).filter(Automation.id == automation_id).update(
        {"last_run_at": now, "last_run_status": status}
    )
    db.commit()
    return run
