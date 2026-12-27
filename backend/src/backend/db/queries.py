import json
import logging
from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from uuid import UUID

from protocol.started_sessions import STARTED_BY_SESSION_ID
from shared import access, grantee_view

# Imported by name: several functions below bind a local `access`.
from shared.access import instance_role as _instance_role
from shared.database import (
    AgentInstance,
    AgentStatus,
    Machine,
    UserInstanceAccess,
    TeamInstanceAccess,
    APIKey,
    Message,
    MessageAttachment,
    ProjectGrant,
    PushToken,
    Team,
    TeamMember,
    User,
    AgentType,
    InstanceAccessLevel,
    SenderType,
    Task,
    TaskActivity,
    TaskComment,
)
from shared.database.agent_instances import (
    forget_quiet_turn_end,
    lock_for_metadata,
    noted_prompt_id,
    withdraw_archive_after_turn,
)
from shared.database.liveness import LiveState, compute_live_state, is_fresh
from shared.database.automation_models import Automation, AutomationRun
from shared.database.session_messages import written_by_a_session
from shared.database.session_runs import sessions_below
from shared.hooks import CAPABILITY_GRANT_WRITE, run_user_delete_hooks
from sqlalchemy import (
    ColumnElement,
    case,
    cast,
    desc,
    exists,
    func,
    or_,
    select,
    text,
    true,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session, joinedload, subqueryload

# Import Pydantic models for type-safe returns
from backend.db import automation_queries, collab_queries
from backend.db.access_events import notify_access_changed, team_member_ids
from backend.models import (
    AgentInstanceResponse,
    AgentInstanceDetail,
    AutomationRefResponse,
    PrincipalResponse,
    AgentTypeOverview,
    MessageResponse,
    InstanceShareResponse,
    TaskSessionRelationLiteral,
    TaskSessionResponse,
)


ACCESS_PRIORITY = {
    InstanceAccessLevel.READ: 1,
    InstanceAccessLevel.WRITE: 2,
}


def _normalize_email(email: str) -> str:
    """Normalize email for case-insensitive comparisons while preserving original casing elsewhere."""
    return email.strip().lower()


def _message_to_response(
    msg: Message, *, include_email: bool = True
) -> MessageResponse:
    """`include_email=False` for anyone but the session's owner: a shared
    session names its writers by display name, never by address (§10.4)."""
    sender = msg.sender_user
    return MessageResponse(
        id=str(msg.id),
        content=msg.content,
        sender_type=msg.sender_type.value,
        sender_user_id=str(msg.sender_user_id) if msg.sender_user_id else None,
        sender_user_email=sender.email if sender and include_email else None,
        sender_user_display_name=sender.display_name if sender else None,
        created_at=msg.created_at,
        requires_user_input=msg.requires_user_input,
        message_metadata=msg.message_metadata,
    )


def _instance_access_to_response(
    access_obj: UserInstanceAccess, *, is_owner: bool = False
) -> InstanceShareResponse:
    user = access_obj.user
    return InstanceShareResponse(
        id=str(access_obj.id),
        email=access_obj.shared_email,
        access=access_obj.access,
        user_id=str(access_obj.user_id) if access_obj.user_id else None,
        display_name=user.display_name if user else None,
        avatar_image_uri=user.avatar_image_uri if user else None,
        invited=access_obj.user_id is None,
        lapsed=access_obj.lapsed_at is not None,
        is_owner=is_owner,
        created_at=access_obj.created_at,
        updated_at=access_obj.updated_at,
    )


def _instance_owner_share_response(instance: AgentInstance) -> InstanceShareResponse:
    owner_user = instance.user
    email = (owner_user.email if owner_user else None) or None
    display_name = owner_user.display_name if owner_user else None
    created_at = (
        instance.started_at if instance.started_at else datetime.now(timezone.utc)
    )
    return InstanceShareResponse(
        id=str(instance.id),
        email=email,
        access=InstanceAccessLevel.WRITE,
        user_id=str(instance.user_id),
        display_name=display_name,
        avatar_image_uri=owner_user.avatar_image_uri if owner_user else None,
        invited=False,
        is_owner=True,
        created_at=created_at,
        updated_at=created_at,
    )


def _get_user_by_email(db: Session, email: str) -> User | None:
    normalized = _normalize_email(email)
    return db.query(User).filter(func.lower(User.email) == normalized).first()


def _compute_effective_instance_access(
    db: Session, instance: AgentInstance, user_id: UUID
) -> InstanceAccessLevel | None:
    """owner ⇒ WRITE, else max(direct share, team share, project grant).

    The pre-P3 body (owner + `user_instance_access` + `team_instance_access`)
    is `shared.access.session_share_access`, kept as the inner call; the
    project term is folded in by `shared.access.instance_access`.
    """
    return access.instance_access(db, user_id, instance)


def get_instance_and_access(
    db: Session, instance_id: UUID, user_id: UUID
) -> tuple[AgentInstance | None, InstanceAccessLevel | None]:
    instance = db.query(AgentInstance).filter(AgentInstance.id == instance_id).first()
    if not instance:
        return None, None

    access = _compute_effective_instance_access(db, instance, user_id)
    return instance, access


def _require_instance_access(
    db: Session,
    instance_id: UUID,
    user_id: UUID,
    required: InstanceAccessLevel,
) -> tuple[AgentInstance | None, InstanceAccessLevel | None]:
    instance, access = get_instance_and_access(db, instance_id, user_id)
    if not instance:
        return None, None

    if access is None or ACCESS_PRIORITY[access] < ACCESS_PRIORITY[required]:
        return None, None

    return instance, access


def _get_instance_message_stats(db: Session, instance_ids: list[UUID]) -> dict:
    """
    Get what a session row shows for several instances at once.
    Returns a dict mapping instance_id to latest_message, latest_message_at
    and has_foreign_messages.

    Both parts are bounded index probes per session, so the cost does not grow
    with how many messages a session holds. Nothing here counts messages: a
    list row has no use for the number, and counting every message made a
    long-running user's session list run past the statement timeout.
    """
    if not instance_ids:
        return {}

    owner = (
        select(AgentInstance.id, AgentInstance.user_id)
        .where(AgentInstance.id.in_(instance_ids))
        .subquery("owner")
    )

    # The newest message: one backward probe of `idx_messages_instance_created`.
    # `id` breaks a `created_at` tie so the same row wins every time. The inner
    # join keeps a session with no messages out of the result, as before;
    # callers default its stats.
    latest = (
        select(Message.content, Message.created_at)
        .where(Message.agent_instance_id == owner.c.id)
        .order_by(desc(Message.created_at), desc(Message.id))
        .limit(1)
        .lateral("latest_message")
    )

    # Whether someone besides the owner wrote here (a shared session's other
    # writers), so a list knows which rows need participants. Only user
    # messages carry `sender_user_id`, so the check reads the
    # `ix_messages_user_instance_created` partial index, not agent output.
    has_foreign = exists(
        select(Message.id).where(
            Message.agent_instance_id == owner.c.id,
            Message.sender_type == SenderType.USER,
            Message.sender_user_id.isnot(None),
            Message.sender_user_id != owner.c.user_id,
        )
    )

    results = db.execute(
        select(
            owner.c.id.label("agent_instance_id"),
            latest.c.content,
            latest.c.created_at,
            has_foreign.label("has_foreign"),
        )
        .select_from(owner)
        .join(latest, true())
    ).all()

    stats = {}
    for row in results:
        stats[row.agent_instance_id] = {
            "latest_message": row.content,
            "latest_message_at": row.created_at,
            "has_foreign_messages": row.has_foreign,
        }

    return stats


# Re-exported for the public share viewer (`share_queries`), which draws the
# same line; the definition lives in `shared.grantee_view` so the relay's
# watcher frames cannot drift from these rows.
DISPLAY_SESSION_CONFIG_KEYS = grantee_view.DISPLAY_SESSION_CONFIG_KEYS


def _user_principal(user: User | None) -> PrincipalResponse:
    if user is None:
        return PrincipalResponse(type="user", name="Deleted user")
    return PrincipalResponse(
        type="user",
        id=user.id,
        # display_name only — never the owner's email (§10.4).
        name=user.display_name,
        avatar_image_uri=user.avatar_image_uri,
        emoji=user.avatar_emoji,
        updated_at=user.updated_at,
    )


def redact_for_grantee(
    response: AgentInstanceResponse | AgentInstanceDetail,
    owner: User | None,
    role: str | None,
) -> None:
    """Turn a session row into what someone it was shared with may see.

    In place. Adds who owns it and the caller's standing; strips what locates
    the owner's machine — `home_dir`, `machine_id`, absolute paths in
    `project` and the metadata — and narrows `session_config` to the display
    subset, the same line the public share viewer draws. Beyond privacy this
    is the second layer of §10.2: with no `machine_id` a client has nothing to
    aim a terminal, file or git RPC at, so a viewer cannot reach the daemon
    even through a UI entry point someone forgot to hide.
    """
    response.owner = _user_principal(owner)
    response.viewer_role = role  # type: ignore[assignment]
    response.home_dir = None
    response.machine_id = None
    response.project = grantee_view.project_label(response.project)
    response.instance_metadata = grantee_view.grantee_metadata(
        response.instance_metadata
    )
    response.session_config = grantee_view.display_session_config(
        response.session_config
    )
    if isinstance(response, AgentInstanceDetail):
        # The owner's uncommitted working tree. The Files/Git panel is
        # owner-only (§8.2), so nothing on a grantee's page reads it.
        response.git_diff = None


def _apply_grantee_view(
    db: Session,
    user_id: UUID,
    instances: list[AgentInstance],
    responses: Sequence[AgentInstanceResponse],
) -> None:
    """`redact_for_grantee` over every row of a list the caller does not own,
    with the owners and roles fetched in a handful of queries."""
    foreign = [
        (instance, response)
        for instance, response in zip(instances, responses)
        if instance.user_id != user_id
    ]
    if not foreign:
        return
    owner_ids = {instance.user_id for instance, _ in foreign}
    owners = {u.id: u for u in db.query(User).filter(User.id.in_(owner_ids))}
    roles = access.instance_roles(db, user_id, [instance for instance, _ in foreign])
    for instance, response in foreign:
        redact_for_grantee(
            response, owners.get(instance.user_id), roles.get(instance.id)
        )


def format_agent_instance(
    instance: AgentInstance, message_stats: dict | None = None
) -> AgentInstanceResponse:
    """
    Helper function to format an agent instance consistently.

    Args:
        instance: The AgentInstance to format
        message_stats: Optional pre-computed message statistics mapping instance_id to
            metadata with 'latest_message' and 'latest_message_at'.
    """
    # Get stats for this instance, defaulting to empty values if not found
    stats_map = message_stats or {}
    stats = stats_map.get(instance.id, {})
    latest_message = stats.get("latest_message")
    latest_message_at = stats.get("latest_message_at")

    metadata = (
        dict(instance.instance_metadata)
        if isinstance(instance.instance_metadata, dict)
        else None
    )

    session_config = (
        dict(instance.session_config)
        if isinstance(instance.session_config, dict)
        else None
    )

    payload = {
        "instance_metadata": metadata,
        "session_config": session_config,
        "agent_profile_id": str(instance.agent_profile_id)
        if instance.agent_profile_id
        else None,
        "id": str(instance.id),
        "agent_type_id": str(instance.agent_type_id) if instance.agent_type_id else "",
        "agent_type_name": instance.agent_type.name
        if instance.agent_type
        else "Unknown",
        "name": instance.name,
        "status": instance.status,
        "started_at": instance.started_at,
        "ended_at": instance.ended_at,
        "latest_message": latest_message,
        "latest_message_at": latest_message_at,
        "last_heartbeat_at": instance.last_heartbeat_at,
        "project": instance.project,
        "project_id": str(instance.project_id) if instance.project_id else None,
        "task_id": str(instance.task_id) if instance.task_id else None,
        "home_dir": instance.home_dir,
        "machine_id": str(instance.machine_id) if instance.machine_id else None,
        "pinned_at": instance.pinned_at,
        "live_state": _live_state_for(instance),
        "rate_limited": instance.rate_limited_until is not None,
        "rate_limit_resets_at": instance.rate_limited_until,
    }

    return AgentInstanceResponse.model_validate(payload)


def _live_state_for(instance: AgentInstance) -> LiveState:
    """Derived liveness for an instance, tolerant of an unloaded machine.

    ``instance.machine`` is a viewonly relationship; list queries joinedload it,
    but if a caller hasn't, fall back to agent-heartbeat-only rather than
    reporting a false "machine offline".
    """
    machine_heartbeat = None
    if instance.machine_id is not None:
        machine = getattr(instance, "machine", None)
        machine_heartbeat = getattr(machine, "last_heartbeat_at", None)

    return compute_live_state(
        status=instance.status,
        instance_last_heartbeat_at=instance.last_heartbeat_at,
        machine_id=instance.machine_id,
        machine_last_heartbeat_at=machine_heartbeat,
        started_at=instance.started_at,
    )


def get_all_agent_types_with_instances(
    db: Session, user_id: UUID
) -> list[AgentTypeOverview]:
    """Get all non-deleted agent types with their instances for a specific user - OPTIMIZED"""
    # Get all non-deleted agent types for this user with instances in a single query
    agent_types = (
        db.query(AgentType)
        .filter(AgentType.user_id == user_id, AgentType.is_deleted.is_(False))
        .options(subqueryload(AgentType.instances))
        .all()
    )

    # Collect all instance IDs for bulk message stats query (excluding DELETED)
    all_instance_ids = []
    for agent_type in agent_types:
        for instance in agent_type.instances:
            if instance.status != AgentStatus.DELETED:
                all_instance_ids.append(instance.id)

    # The same per-session stats every session list reads: a grouped count
    # plus a one-row lookup of the latest message, never a window over every
    # message row of every session the user has.
    message_stats = _get_instance_message_stats(db, all_instance_ids)

    result = []
    for agent_type in agent_types:
        # Filter out DELETED instances
        instances = [i for i in agent_type.instances if i.status != AgentStatus.DELETED]

        # Create a list of instances with their stats
        instances_with_stats = []
        for instance in instances:
            stats = message_stats.get(instance.id, {})
            instances_with_stats.append(
                {
                    "instance": instance,
                    "latest_message_at": stats.get("latest_message_at"),
                    "latest_message": stats.get("latest_message"),
                }
            )

        # Sort instances: AWAITING_INPUT instances first, then by most recent activity
        def sort_key(item):
            instance = item["instance"]
            latest_at = item["latest_message_at"]

            # If instance is awaiting input, prioritize it
            if instance.status == AgentStatus.AWAITING_INPUT:
                # Sort by when the question was asked (last message time)
                if latest_at:
                    return (0, latest_at)
                else:
                    return (0, instance.started_at)

            # Otherwise sort by last activity
            last_activity = latest_at if latest_at else instance.started_at
            return (1, -last_activity.timestamp())

        sorted_items = sorted(instances_with_stats, key=sort_key)

        # Format instances with optimized data
        formatted_instances = []
        for item in sorted_items:
            instance = item["instance"]
            metadata = (
                instance.instance_metadata
                if isinstance(instance.instance_metadata, dict)
                else {}
            )
            session_config = (
                dict(instance.session_config)
                if isinstance(instance.session_config, dict)
                else None
            )
            payload = {
                "instance_metadata": metadata,
                "session_config": session_config,
                "agent_profile_id": str(instance.agent_profile_id)
                if instance.agent_profile_id
                else None,
                "id": str(instance.id),
                "agent_type_id": str(instance.agent_type_id)
                if instance.agent_type_id
                else "",
                "agent_type_name": instance.agent_type.name
                if instance.agent_type
                else "Unknown",
                "name": instance.name,
                "status": instance.status,
                "started_at": instance.started_at,
                "ended_at": instance.ended_at,
                "latest_message": item["latest_message"],
                "latest_message_at": item["latest_message_at"],
                "last_heartbeat_at": instance.last_heartbeat_at,
                "project": instance.project,
                "project_id": str(instance.project_id) if instance.project_id else None,
                "machine_id": str(instance.machine_id) if instance.machine_id else None,
            }
            formatted_instances.append(AgentInstanceResponse.model_validate(payload))

        result.append(
            AgentTypeOverview(
                id=str(agent_type.id),
                name=agent_type.name,
                created_at=agent_type.created_at,
                recent_instances=formatted_instances,
                total_instances=len(instances),
                active_instances=sum(
                    1 for i in instances if i.status == AgentStatus.ACTIVE
                ),
            )
        )

    shared_instances, _ = get_all_agent_instances(db, user_id, scope="shared")
    if shared_instances:

        def shared_sort_key(inst: AgentInstanceResponse):
            latest = inst.latest_message_at or inst.started_at
            timestamp = latest.timestamp() if latest else 0
            priority = 0 if inst.status == AgentStatus.AWAITING_INPUT else 1
            return (priority, -timestamp)

        sorted_shared = sorted(shared_instances, key=shared_sort_key)
        total_shared = len(sorted_shared)
        active_shared = sum(
            1 for inst in sorted_shared if inst.status == AgentStatus.ACTIVE
        )

        result.append(
            AgentTypeOverview(
                id="shared-with-me",
                name="Shared with me",
                created_at=datetime.now(timezone.utc),
                recent_instances=sorted_shared,
                total_instances=total_shared,
                active_instances=active_shared,
            )
        )

    return result


CLOSED_STATUSES = frozenset(
    {
        AgentStatus.COMPLETED,
        AgentStatus.FAILED,
        AgentStatus.KILLED,
        AgentStatus.DISCONNECTED,
    }
)

# How long past its reset a rate-limited row keeps surfacing to the sweep. The
# projection only advances when new usage arrives, so a session that gets
# limited and then dies (machine offline forever) would otherwise keep a stale
# non-null rate_limited_until and be retried indefinitely. Beyond this age we
# assume it won't recover on its own and drop it from `?rate_limited_only=true`.
# (Belt to the §3 reaper's suspenders — the row still clears if the session ever
# PATCHes fresh under-limit usage.)
_RATE_LIMIT_MAX_AGE = timedelta(hours=24)


def _naive_utc(value: datetime) -> datetime:
    """``agent_instances.started_at`` is a naive-UTC column; compare like for like."""
    if value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def get_all_agent_instances(
    db: Session,
    user_id: UUID,
    limit: int | None = None,
    offset: int = 0,
    scope: str = "me",
    active_only: bool = False,
    rate_limited_only: bool = False,
    caller_instance_id: UUID | str | None = None,
    started_after: datetime | None = None,
    started_before: datetime | None = None,
    started_by: UUID | None = None,
    started_below: UUID | None = None,
) -> tuple[list[AgentInstanceResponse], int]:
    """Get agent instances for a user based on requested visibility scope.

    ``started_after`` / ``started_before`` bound ``started_at`` as a half-open
    window ``[after, before)`` — the same field the list is ordered by, so a
    window is a contiguous slice of it. Either side may be omitted. Aware values
    are converted to UTC; naive ones are taken as UTC already (the column is
    naive UTC, so an aware ``+08:00`` must not reach Postgres, which would drop
    the offset and compare the wall-clock as UTC).

    ``rate_limited_only`` narrows to sessions currently blocked by a time-window
    rate limit (``rate_limited_until IS NOT NULL``), bounded to the recent past
    by ``_RATE_LIMIT_MAX_AGE`` so a permanently-dead session isn't retried
    forever. Uses the partial index on ``rate_limited_until``.

    ``caller_instance_id`` is the session the request originates from (the CLI
    fills it from ``VICOA_AGENT_INSTANCE_ID`` when it runs inside an agent). If
    that caller is itself an automation-spawned session, the sweep drops *that
    automation's own* sessions — so the auto-continue automation can't
    flag-and-continue its own runs — while leaving other automations' and users'
    rate-limited sessions visible (and continuable). A human/manual caller (no
    id, or an id not tied to an automation) sees everything.

    ``started_by`` keeps the sessions another session started itself,
    ``started_below`` also those started in turn. The latter only of one of the
    user's own sessions.
    """

    scope = (scope or "me").lower()
    if scope not in {"me", "shared", "all"}:
        raise ValueError(f"Invalid agent instance scope: {scope}")

    query = (
        db.query(AgentInstance)
        .filter(AgentInstance.status != AgentStatus.DELETED)
        .options(
            joinedload(AgentInstance.agent_type),
            # Derived live_state compares against the machine heartbeat; without
            # this the list would fire one extra query per row.
            joinedload(AgentInstance.machine),
        )
        .order_by(desc(AgentInstance.started_at))
    )

    if active_only:
        query = query.filter(AgentInstance.status.notin_(CLOSED_STATUSES))

    if started_after is not None:
        query = query.filter(AgentInstance.started_at >= _naive_utc(started_after))
    if started_before is not None:
        query = query.filter(AgentInstance.started_at < _naive_utc(started_before))

    if started_by is not None:
        query = query.filter(
            AgentInstance.instance_metadata[STARTED_BY_SESSION_ID].astext
            == str(started_by)
        )

    if started_below is not None:
        starter = (
            db.query(AgentInstance)
            .filter(AgentInstance.id == started_below, AgentInstance.user_id == user_id)
            .first()
        )
        below = sessions_below(db, starter) if starter is not None else []
        if not below:
            return [], 0
        query = query.filter(AgentInstance.id.in_([member.id for member in below]))

    if rate_limited_only:
        cutoff = datetime.now(timezone.utc) - _RATE_LIMIT_MAX_AGE
        query = query.filter(
            AgentInstance.rate_limited_until.isnot(None),
            AgentInstance.rate_limited_until >= cutoff,
        )
        # Self-exclusion: if the caller is itself an automation-spawned session,
        # drop *that automation's own* sessions. The auto-continue automation is
        # a plain spawn automation on the same account, so a run that fires while
        # limited flags its OWN session — which the next run would then continue,
        # a self-reference loop that fans out and burns budget. Scoping to the
        # caller's automation keeps OTHER automations' rate-limited runs (and
        # users' sessions) visible so they can still be continued.
        caller_uuid: UUID | None = None
        if caller_instance_id:
            try:
                caller_uuid = UUID(str(caller_instance_id))
            except (ValueError, TypeError):
                caller_uuid = None
        caller_automation_id = None
        if caller_uuid is not None:
            # One indexed lookup (ix_automation_runs_agent_instance).
            caller_automation_id = (
                db.query(AutomationRun.automation_id)
                .filter(AutomationRun.agent_instance_id == caller_uuid)
                .limit(1)
                .scalar()
            )
        if caller_automation_id is not None:
            own_automation_session = (
                exists()
                .where(AutomationRun.agent_instance_id == AgentInstance.id)
                .where(AutomationRun.automation_id == caller_automation_id)
            )
            query = query.filter(~own_automation_session)

    if scope == "me":
        query = query.filter(AgentInstance.user_id == user_id)
    else:
        # Direct share, team session share, or a project grant covering
        # sessions — one resolver (shared.access) for every path.
        shared_instances_select = access.shared_instance_select(user_id)

        if scope == "shared":
            query = query.filter(
                AgentInstance.user_id != user_id,
                AgentInstance.id.in_(shared_instances_select),
            )
        else:  # scope == "all"
            query = query.filter(
                or_(
                    AgentInstance.user_id == user_id,
                    AgentInstance.id.in_(shared_instances_select),
                )
            )

    total = query.order_by(None).count()

    if offset:
        query = query.offset(offset)
    if limit is not None:
        query = query.limit(limit)

    instances = query.all()

    # Get all instance IDs for bulk message stats query
    instance_ids = [instance.id for instance in instances]

    # Get message stats for all instances in one efficient query
    message_stats = _get_instance_message_stats(db, instance_ids)

    # Format instances using helper function with pre-computed stats
    responses = [
        format_agent_instance(instance, message_stats) for instance in instances
    ]
    _attach_list_participants(db, instances, responses, message_stats)
    if scope != "me":
        _apply_grantee_view(db, user_id, instances, responses)
    return responses, total


def get_user_activity(
    db: Session, user_id: UUID, since: datetime | None = None
) -> dict:
    """Aggregate the user's activity for the profile page.

    Returns ``{daily, total_user_messages, total_sessions}`` scoped to the
    user's own sessions:
    - ``daily``: UTC ``YYYY-MM-DD`` -> count of user-sent messages that day
      (drives the heatmap/streak). ``since`` (a naive UTC datetime) limits it to
      that day onward for incremental sync.
    - ``total_user_messages``: all-time count of user-sent messages.
    - ``total_sessions``: all-time session count.

    A message another agent session wrote is stored as a USER message too. It is
    not the user's activity, so those are counted apart and taken off.

    The message counts read only USER rows, through the partial indexes
    ``ix_messages_user_instance_created`` and
    ``ix_messages_from_session_instance_created``, so they cost what the user
    typed, not what their agents wrote. Keep them to ``count(*)`` and ``created_at``:
    any other message column, ``count(Message.id)`` included, is not in that
    index, and needing one reads the table row behind every entry again.
    There is no all-messages total any more: counting the agents' messages too
    grows with everything the agents ever wrote, and took seconds on a large
    account even from an index.

    ``Message.created_at`` is a naive-UTC column, so days are bucketed with
    ``to_char`` directly.
    """
    day_expr = func.to_char(Message.created_at, "YYYY-MM-DD")

    def _daily(*extra: ColumnElement[bool]) -> dict[str, int]:
        query = (
            db.query(day_expr.label("day"), func.count().label("n"))
            .select_from(Message)
            .join(AgentInstance, Message.agent_instance_id == AgentInstance.id)
            .filter(
                AgentInstance.user_id == user_id,
                Message.sender_type == SenderType.USER,
                *extra,
            )
        )
        if since is not None:
            query = query.filter(Message.created_at >= since)
        return {row.day: int(row.n) for row in query.group_by(day_expr).all()}

    def _total(*extra: ColumnElement[bool]) -> int:
        count = (
            db.query(func.count())
            .select_from(Message)
            .join(AgentInstance, Message.agent_instance_id == AgentInstance.id)
            .filter(
                AgentInstance.user_id == user_id,
                Message.sender_type == SenderType.USER,
                *extra,
            )
            .scalar()
        )
        return int(count or 0)

    from_sessions = _daily(written_by_a_session())
    typed = {day: count - from_sessions.get(day, 0) for day, count in _daily().items()}
    daily = {day: count for day, count in typed.items() if count > 0}
    total_user_messages = _total() - _total(written_by_a_session())

    total_sessions = (
        db.query(func.count(AgentInstance.id))
        .filter(AgentInstance.user_id == user_id)
        .scalar()
    )

    return {
        "daily": daily,
        "total_user_messages": total_user_messages,
        "total_sessions": int(total_sessions or 0),
    }


def get_onboarding_status(db: Session, user_id: UUID) -> dict[str, bool]:
    """Which onboarding steps the user has done, for the getting-started
    checklists on the dashboard and the mobile home.

    One round trip of ``EXISTS`` probes, each stopping at the first matching
    row, so the cost doesn't grow with the account's history. The checklists
    used to read ``total_user_messages`` from ``get_user_activity``, an
    all-time count that outran the statement timeout on large accounts and
    left "send a message" unchecked for the people who had sent the most.

    Each key is a fact, not a checklist step, so a client maps the ones its
    checklist needs. Every one is scoped to what the user owns: their own
    machines, sessions, tasks on their own projects (``Task.user_id`` is the
    project owner), and automations.

    A session counts as a connected agent too, for a machine since removed or a
    daemon too old to report its agents. Prompts an import brought in were sent
    before Vicoa, so they don't count as a sent message; in an imported session
    only those lack a sender.
    """
    installed_agent = func.jsonb_path_exists(
        Machine.machine_metadata, "$.available_agents.* ? (@ == true)"
    )
    user_message = (
        select(Message.id)
        .where(
            Message.agent_instance_id == AgentInstance.id,
            Message.sender_type == SenderType.USER,
            or_(
                Message.sender_user_id.isnot(None),
                AgentInstance.instance_metadata["imported_from"].astext.is_(None),
            ),
        )
        .exists()
    )
    row = db.execute(
        select(
            select(Machine.id)
            .where(Machine.user_id == user_id)
            .exists()
            .label("machine_connected"),
            or_(
                select(Machine.id)
                .where(Machine.user_id == user_id, installed_agent)
                .exists(),
                select(AgentInstance.id)
                .where(AgentInstance.user_id == user_id)
                .exists(),
            ).label("agent_connected"),
            select(AgentInstance.id)
            .where(AgentInstance.user_id == user_id, user_message)
            .exists()
            .label("message_sent"),
            select(Task.id)
            .where(Task.user_id == user_id)
            .exists()
            .label("task_created"),
            select(Automation.id)
            .where(Automation.user_id == user_id)
            .exists()
            .label("automation_created"),
        )
    ).one()
    return {
        "machine_connected": bool(row.machine_connected),
        "agent_connected": bool(row.agent_connected),
        "message_sent": bool(row.message_sent),
        "task_created": bool(row.task_created),
        "automation_created": bool(row.automation_created),
    }


def get_agent_summary(db: Session, user_id: UUID) -> dict:
    """Get lightweight summary of agent counts without fetching detailed instance data"""

    # Single query to get all counts using conditional aggregation (excluding DELETED)
    stats = (
        db.query(
            func.count(AgentInstance.id).label("total"),
            func.count(case((AgentInstance.status == AgentStatus.ACTIVE, 1))).label(
                "active"
            ),
            func.count(case((AgentInstance.status == AgentStatus.COMPLETED, 1))).label(
                "completed"
            ),
        )
        .filter(
            AgentInstance.user_id == user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
        .first()
    )

    # Handle the case where stats might be None (though COUNT queries always return a row)
    if stats:
        total_instances = stats.total or 0
        active_instances = stats.active or 0
        completed_instances = stats.completed or 0
    else:
        total_instances = 0
        active_instances = 0
        completed_instances = 0

    # Count by agent type and status (for fleet overview, excluding DELETED)
    # Get instances with their agent types
    agent_type_stats = (
        db.query(
            AgentType.id,
            AgentType.name,
            AgentInstance.status,
            func.count(AgentInstance.id).label("count"),
        )
        .join(AgentInstance, AgentInstance.agent_type_id == AgentType.id)
        .filter(
            AgentType.user_id == user_id,
            AgentType.is_deleted.is_(False),
            AgentInstance.status != AgentStatus.DELETED,
        )
        .group_by(AgentType.id, AgentType.name, AgentInstance.status)
        .all()
    )

    # Format agent type stats
    agent_types_summary = {}
    for type_id, type_name, status, count in agent_type_stats:
        # Agent types are now stored in lowercase, so no normalization needed
        if type_name not in agent_types_summary:
            agent_types_summary[type_name] = {
                "id": str(type_id),
                "name": type_name,
                "total_instances": 0,
                "active_instances": 0,
            }

        agent_types_summary[type_name]["total_instances"] += count
        if status == AgentStatus.ACTIVE:
            agent_types_summary[type_name]["active_instances"] += count

    return {
        "total_instances": total_instances,
        "active_instances": active_instances,
        "completed_instances": completed_instances,
        "agent_types": list(agent_types_summary.values()),
    }


def get_agent_type_instances(
    db: Session, agent_type_id: UUID, user_id: UUID
) -> list[AgentInstanceResponse] | None:
    """Get all instances for a specific agent type"""

    agent_type = (
        db.query(AgentType)
        .filter(
            AgentType.id == agent_type_id,
            AgentType.user_id == user_id,
            AgentType.is_deleted.is_(False),
        )
        .first()
    )
    if not agent_type:
        return None

    instances = (
        db.query(AgentInstance)
        .filter(
            AgentInstance.agent_type_id == agent_type_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
        .options(
            joinedload(AgentInstance.agent_type),
        )
        .order_by(desc(AgentInstance.started_at))
        .all()
    )

    # Get all instance IDs for bulk message stats query
    instance_ids = [instance.id for instance in instances]

    # Get message stats for all instances in one efficient query
    message_stats = _get_instance_message_stats(db, instance_ids)

    # Format instances using helper function with pre-computed stats
    return [format_agent_instance(instance, message_stats) for instance in instances]


def get_agent_profile_instances(
    db: Session, profile_id: UUID, user_id: UUID, limit: int = 50
) -> list[AgentInstanceResponse]:
    """An agent preset's run history: the sessions it started, newest first.

    ``agent_instances.agent_profile_id`` is provenance stamped at spawn, so this
    is a true history — it keeps listing runs whose preset has since been
    edited, and editing the preset never rewrites what already ran.

    The caller has already proven it owns the profile; the ``user_id`` filter
    here is the house rule, and load-bearing — a session must never be readable
    through a second door that skips the instance's own scoping.
    """
    instances = (
        db.query(AgentInstance)
        .filter(
            AgentInstance.agent_profile_id == profile_id,
            AgentInstance.user_id == user_id,
            AgentInstance.status != AgentStatus.DELETED,
        )
        .options(
            joinedload(AgentInstance.agent_type),
            # live_state compares against the machine heartbeat.
            joinedload(AgentInstance.machine),
        )
        .order_by(desc(AgentInstance.started_at))
        .limit(limit)
        .all()
    )
    message_stats = _get_instance_message_stats(db, [i.id for i in instances])
    return [format_agent_instance(instance, message_stats) for instance in instances]


def get_agent_instance_detail(
    db: Session,
    instance_id: UUID,
    user_id: UUID,
    message_limit: int | None = None,
    before_message_id: UUID | None = None,
) -> AgentInstanceDetail | None:
    """Get detailed information about a specific agent instance for a specific user with optional message pagination using cursor"""

    instance, access = _require_instance_access(
        db, instance_id, user_id, InstanceAccessLevel.READ
    )
    if not instance or not access:
        return None

    instance = (
        db.query(AgentInstance)
        .filter(AgentInstance.id == instance_id)
        .options(joinedload(AgentInstance.agent_type))
        .first()
    )

    if not instance:
        return None

    # Build message query
    messages_query = (
        db.query(Message)
        .options(joinedload(Message.sender_user))
        .filter(Message.agent_instance_id == instance_id)
    )

    # If cursor provided, get messages before that message
    if before_message_id:
        cursor_message = (
            db.query(Message.created_at).filter(Message.id == before_message_id).first()
        )
        if cursor_message:
            messages_query = messages_query.filter(
                Message.created_at < cursor_message.created_at
            )

    # Order by created_at DESC and apply limit
    messages_query = messages_query.order_by(desc(Message.created_at))
    if message_limit is not None:
        messages_query = messages_query.limit(message_limit)

    messages = messages_query.all()

    # Reverse to get chronological order (oldest first) for display
    messages = list(reversed(messages))

    is_owner = instance.user_id == user_id
    # Format messages for chat display
    formatted_messages = [
        _message_to_response(msg, include_email=is_owner) for msg in messages
    ]

    metadata = (
        instance.instance_metadata
        if isinstance(instance.instance_metadata, dict)
        else None
    )

    session_config = (
        dict(instance.session_config)
        if isinstance(instance.session_config, dict)
        else None
    )

    detail = AgentInstanceDetail(
        id=str(instance.id),
        agent_type_id=str(instance.agent_type_id) if instance.agent_type_id else "",
        agent_type_name=instance.agent_type.name if instance.agent_type else "Unknown",
        name=instance.name,
        status=instance.status,
        started_at=instance.started_at,
        ended_at=instance.ended_at,
        git_diff=instance.git_diff,
        messages=formatted_messages,
        last_read_message_id=str(instance.last_read_message_id)
        if instance.last_read_message_id
        else None,
        last_heartbeat_at=instance.last_heartbeat_at,
        access_level=access,
        is_owner=is_owner,
        instance_metadata=metadata,
        session_config=session_config,
        project=instance.project,
        project_id=str(instance.project_id) if instance.project_id else None,
        task_id=str(instance.task_id) if instance.task_id else None,
        home_dir=instance.home_dir,
        machine_id=str(instance.machine_id) if instance.machine_id else None,
        live_state=_live_state_for(instance),
        rate_limited=instance.rate_limited_until is not None,
        rate_limit_resets_at=instance.rate_limited_until,
    )
    detail.participants = _participants_by_instance(db, [instance])[instance.id]
    detail.automation = _started_by_automation(db, user_id, instance.id)
    if not is_owner:
        redact_for_grantee(
            detail,
            db.get(User, instance.user_id),
            _instance_role(db, user_id, instance),
        )
    return detail


def _started_by_automation(
    db: Session, user_id: UUID, instance_id: UUID
) -> AutomationRefResponse | None:
    """The automation that started this session, or one that runs in it, if
    the caller may see it.

    Seeing the session is not enough: a collaborator reaches the automation
    only through the project its folder files it under, which is usually,
    but not always, the project the session landed in."""
    automation = automation_queries.automation_for_instance(db, instance_id)
    if automation is None:
        return None
    if automation.user_id != user_id and (
        automation_queries.get_visible_automation(db, user_id, automation.id) is None
    ):
        return None
    return AutomationRefResponse(
        id=automation.id,
        title=automation.title,
        runs_here=automation.agent_instance_id == instance_id,
    )


def _participants_by_instance(
    db: Session, instances: list[AgentInstance]
) -> dict[UUID, list[PrincipalResponse]]:
    """Who has written in each session: the owner, then every other account
    that sent a message there, in the order they first did. A message with no
    sender (typed into the owner's terminal) is the owner's. Display names only
    — never an address. One query for the senders and one for the accounts,
    however many sessions."""
    if not instances:
        return {}
    senders: dict[UUID, list[UUID]] = {instance.id: [] for instance in instances}
    rows = (
        db.query(Message.agent_instance_id, Message.sender_user_id)
        .join(AgentInstance, AgentInstance.id == Message.agent_instance_id)
        .filter(
            Message.agent_instance_id.in_(list(senders)),
            Message.sender_user_id.isnot(None),
            Message.sender_user_id != AgentInstance.user_id,
        )
        .group_by(Message.agent_instance_id, Message.sender_user_id)
        .order_by(Message.agent_instance_id, func.min(Message.created_at))
    )
    for instance_id, sender_id in rows:
        senders[instance_id].append(sender_id)
    user_ids = {instance.user_id for instance in instances}
    user_ids.update(uid for ids in senders.values() for uid in ids)
    users = {u.id: u for u in db.query(User).filter(User.id.in_(user_ids))}
    return {
        instance.id: [
            _user_principal(users.get(instance.user_id)),
            *(
                _user_principal(users[uid])
                for uid in senders[instance.id]
                if uid in users
            ),
        ]
        for instance in instances
    }


def _attach_list_participants(
    db: Session,
    instances: list[AgentInstance],
    responses: list[AgentInstanceResponse],
    message_stats: dict,
) -> None:
    """Fill `participants` on the rows of a list that someone besides the
    owner has written in, and only those — a solo row keeps an empty list, so
    the common case costs nothing beyond the stats pass that flagged it."""
    multi = [
        instance
        for instance in instances
        if message_stats.get(instance.id, {}).get("has_foreign_messages")
    ]
    if not multi:
        return
    by_instance = _participants_by_instance(db, multi)
    for instance, response in zip(instances, responses):
        people = by_instance.get(instance.id)
        if people and len(people) > 1:
            response.participants = people


_TERMINAL_STATUSES = frozenset(
    {
        AgentStatus.COMPLETED,
        AgentStatus.KILLED,
        AgentStatus.DELETED,
        AgentStatus.FAILED,
        AgentStatus.DISCONNECTED,
    }
)

_ARCHIVE_BELOW_PASSES = 5

# String values of terminal statuses — used by SSE generators for status-string comparison.
TERMINAL_STATUS_VALUES: frozenset[str] = frozenset(s.value for s in _TERMINAL_STATUSES)


def _notify_terminate(db: Session, instance_id: UUID) -> None:
    """Fire a best-effort NOTIFY so any listening headless process exits cleanly."""
    try:
        channel = f"message_channel_{instance_id}"
        payload = json.dumps(
            {"event_type": "terminate", "instance_id": str(instance_id)}
        )
        db.execute(text(f'NOTIFY "{channel}", :payload'), {"payload": payload})
    except Exception as exc:
        logging.getLogger(__name__).warning(
            "Failed to send terminate NOTIFY for %s: %s", instance_id, exc
        )


def get_managed_instance(
    db: Session, instance_id: UUID, user_id: UUID, *, load_agent_type: bool = False
) -> AgentInstance | None:
    """Load a session the caller may *manage* — rename, pin, archive, delete,
    share: the owner, or a project `admin` whose grant covers sessions
    (collaboration §4). None when invisible (→ 404); `AccessDenied` (→ 403)
    when visible but below admin, so a viewer learns nothing new by trying."""
    query = db.query(AgentInstance).filter(AgentInstance.id == instance_id)
    if load_agent_type:
        query = query.options(joinedload(AgentInstance.agent_type))
    instance = query.first()
    if instance is None:
        return None
    role = access.instance_role(db, user_id, instance)
    if role is None:
        return None
    access.require(role, "admin")
    return instance


def update_instance_status(
    db: Session, instance_id: UUID, user_id: UUID, new_status: AgentStatus
) -> AgentInstanceResponse | None:
    """Update an agent instance status (archive/complete). Owner or project admin."""

    instance = get_managed_instance(db, instance_id, user_id)
    if not instance:
        return None

    # Do not allow updating DELETED instances - they should stay deleted
    if instance.status == AgentStatus.DELETED:
        return None

    # Marked unread: the user wants to come back to it, however its turn ended.
    if new_status == AgentStatus.AWAITING_INPUT:
        lock_for_metadata(db, instance)
        forget_quiet_turn_end(instance)

    # Update status
    instance.status = new_status

    # Set ended_at if completing
    if new_status == AgentStatus.COMPLETED:
        instance.ended_at = datetime.now(timezone.utc)

    # Signal any listening headless process to terminate.
    if new_status in _TERMINAL_STATUSES:
        _notify_terminate(db, instance_id)

    db.commit()

    # Re-query with relationships to ensure they're loaded for format_agent_instance
    instance = (
        db.query(AgentInstance)
        .filter(AgentInstance.id == instance_id)
        .options(
            joinedload(AgentInstance.agent_type),
        )
        .first()
    )

    if not instance:
        return None

    # Get message stats for this single instance
    message_stats = _get_instance_message_stats(db, [instance.id])

    return format_agent_instance(instance, message_stats)


def open_sessions_below(
    db: Session, starter: AgentInstance, user_id: UUID
) -> list[AgentInstance]:
    """The open sessions ``starter`` started, and those started in turn, that
    the caller may manage."""
    return [
        session
        for member in sessions_below(db, starter)
        if member.status not in _TERMINAL_STATUSES
        and (session := db.get(AgentInstance, member.id)) is not None
        and access.role_at_least(access.instance_role(db, user_id, session), "admin")
    ]


def archive_sessions(db: Session, sessions: Sequence[AgentInstance]) -> None:
    """Commits, also when there are none."""
    for session in sessions:
        session.status = AgentStatus.COMPLETED
        session.ended_at = datetime.now(timezone.utc)
        _notify_terminate(db, session.id)
    db.commit()


def archive_sessions_below(
    db: Session, instance_id: UUID, user_id: UUID
) -> list[tuple[UUID, UUID | None]]:
    """Archive the :func:`open_sessions_below` a session. Commits, and returns
    the id and the linked task of each."""
    starter = get_managed_instance(db, instance_id, user_id)
    if starter is None:
        return []
    archived: list[tuple[UUID, UUID | None]] = []
    # One can still start another while the rest are being archived.
    for _ in range(_ARCHIVE_BELOW_PASSES):
        found = open_sessions_below(db, starter, user_id)
        if not found:
            break
        archived.extend((session.id, session.task_id) for session in found)
        archive_sessions(db, found)
    return archived


def has_turn_to_interrupt(session: AgentInstance) -> bool:
    """Whether its agent is working, or waits for the answer to a prompt."""
    waits_on_a_prompt = (
        session.status in (AgentStatus.AWAITING_INPUT, AgentStatus.REVIEWED)
        and noted_prompt_id(session) is not None
    )
    return (
        session.status == AgentStatus.ACTIVE or waits_on_a_prompt
    ) and _live_state_for(session) != LiveState.AGENT_STOPPED


def mark_instance_completed(
    db: Session, instance_id: UUID, user_id: UUID
) -> AgentInstanceResponse | None:
    """Mark an agent instance as completed for a specific user"""
    # Use the generic update_instance_status function
    return update_instance_status(db, instance_id, user_id, AgentStatus.COMPLETED)


# Statement timeout for the account-delete transaction, which is rare and has
# to run every ON DELETE action that points at the user. The slow one is
# `messages.sender_user_id` (SET NULL): it has no index, so the final
# `DELETE FROM users` scans the whole messages table, however little this user
# wrote (their own sessions' messages are already gone by then). On a large
# table that can outlast the connection's default (`shared/database/session.py`,
# 30 s) and the user is left with an account they asked to delete. Raised for
# this transaction only, and still bounded: a delete that runs past this is
# stuck, not slow. The structural fix is an index on `messages.sender_user_id`.
ACCOUNT_DELETE_STATEMENT_TIMEOUT_MS = 300_000


def delete_user_account(db: Session, user_id: UUID) -> None:
    """Delete a user account and all associated data in the correct order"""
    logger = logging.getLogger(__name__)

    # Start a transaction
    try:
        # Run overlay teardown first (billing: cancel any Stripe subscription and
        # delete subscription / billing-event rows before the user row). No-op in
        # the open-source build where the billing overlay is absent. See
        # plans/todos/oss-cut-manifest.md (A4 weld #4).
        run_user_delete_hooks(db, user_id)

        # SET LOCAL ends with this transaction (the commit or rollback below), so
        # the pooled connection goes back with its default. Set after the hooks:
        # a hook may commit, which would end the transaction and the setting.
        db.execute(
            text(f"SET LOCAL statement_timeout = {ACCOUNT_DELETE_STATEMENT_TIMEOUT_MS}")
        )

        # Delete in order of foreign key dependencies
        # Get all agent instances for this user to delete their related data
        all_instances = (
            db.query(AgentInstance.id, AgentInstance.status)
            .filter(AgentInstance.user_id == user_id)
            .all()
        )
        instance_ids = [row.id for row in all_instances]

        # Phase 2b: tell any still-listening headless wrapper / daemon to
        # exit cleanly before we wipe its instance row. NOTIFY is
        # transactional, so listeners only receive "terminate" if this
        # delete actually commits. Skipping instances that are already in
        # a terminal status avoids redundant signals — those listeners
        # already shut down when they entered that status (see
        # update_instance_status).
        # See plans/bugs/p0-agent-jwt-no-db-validation.md (Phase 2b).
        for row in all_instances:
            if row.status not in _TERMINAL_STATUSES:
                _notify_terminate(db, row.id)

        if instance_ids:
            # Delete messages for user's instances
            db.query(Message).filter(
                Message.agent_instance_id.in_(instance_ids)
            ).delete(synchronize_session=False)

        # 3. Delete AgentInstances (depends on AgentType and User)
        db.query(AgentInstance).filter(AgentInstance.user_id == user_id).delete(
            synchronize_session=False
        )

        # 4. Delete AgentTypes (depends on User)
        db.query(AgentType).filter(AgentType.user_id == user_id).delete(
            synchronize_session=False
        )

        # 5. Delete APIKeys (depends on User)
        db.query(APIKey).filter(APIKey.user_id == user_id).delete(
            synchronize_session=False
        )

        # 6. Delete PushTokens (depends on User)
        db.query(PushToken).filter(PushToken.user_id == user_id).delete(
            synchronize_session=False
        )

        # 6b. Collaboration rows the FKs can't reach. `project_grants.principal_id`
        # is polymorphic (no FK), so grants *to* this user are swept by hand;
        # grants *by* them SET NULL. Teams where this user was the only
        # remaining member go too — a team with nobody left in it is
        # unreachable, and its projects demote to personal via SET NULL.
        db.query(ProjectGrant).filter(
            ProjectGrant.principal_type == "user",
            ProjectGrant.principal_id == user_id,
        ).delete(synchronize_session=False)
        # A team survives iff somebody *active* other than the leaver is still
        # on it — that person can reach it and (after the promotion below)
        # administer it. Two subtleties, both of which used to bite:
        #
        #  * `is_distinct_from`, not `!=`: a pending email invite has
        #    `user_id IS NULL`, and `NULL != :me` evaluates to NULL rather than
        #    TRUE, so plain `!=` quietly counted those rows as nobody.
        #  * `status == "active"`, not `!= "removed"`: an *invited* member has
        #    not accepted yet, so counting them would leave a team alive with
        #    no active member and therefore no owner — exactly the state
        #    `_payer_id` cannot answer for.
        other_active_member = (
            exists()
            .where(TeamMember.team_id == Team.id)
            .where(TeamMember.user_id.is_distinct_from(user_id))
            .where(TeamMember.user_id.is_not(None))
            .where(TeamMember.status == "active")
        )
        # Teams we are actually on. A team we were *removed* from is not ours
        # to delete.
        my_team_ids = select(TeamMember.team_id).where(
            TeamMember.user_id == user_id,
            TeamMember.status != "removed",
        )
        orphaned_team_ids = [
            row[0]
            for row in db.query(Team.id)
            .filter(Team.id.in_(my_team_ids), ~other_active_member)
            .all()
        ]
        surviving_team_ids = [
            row[0]
            for row in db.query(Team.id)
            .filter(Team.id.in_(my_team_ids), other_active_member)
            .all()
        ]

        # Every surviving team must keep an active owner: `_payer_id` has
        # nobody to bill without one, and `require_team(minimum="owner")` would
        # make the team permanently unadministerable. Promote the
        # longest-standing active member (admins first, viewers last) when the
        # leaver was the last owner.
        for team_id in surviving_team_ids:
            eligible = db.query(TeamMember).filter(
                TeamMember.team_id == team_id,
                TeamMember.user_id.is_distinct_from(user_id),
                TeamMember.user_id.is_not(None),
                TeamMember.status == "active",
            )
            if eligible.filter(TeamMember.role == "owner").first() is not None:
                continue
            heir = eligible.order_by(
                case(
                    (TeamMember.role == "admin", 0),
                    (TeamMember.role == "member", 1),
                    else_=2,
                ),
                TeamMember.created_at.asc(),
            ).first()
            if heir is not None:
                logger.info(
                    "team %s: promoting member %s to owner as %s deletes their account",
                    team_id,
                    heir.user_id,
                    user_id,
                )
                heir.role = "owner"
                heir.lapsed_role = None

        # A team's projects, labels and agents keep their creator in
        # `user_id`, whose FK CASCADEs: hand them to the team's owner first,
        # or deleting this account would delete the team's work.
        collab_queries.reassign_team_rows_from(db, user_id)

        if orphaned_team_ids:
            # `principal_id` is polymorphic, so team grants have no FK to
            # cascade through. `team_members` / `team_invites` do (CASCADE), so
            # any outstanding invite to a team nobody is left on goes with it.
            db.query(ProjectGrant).filter(
                ProjectGrant.principal_type == "team",
                ProjectGrant.principal_id.in_(orphaned_team_ids),
            ).delete(synchronize_session=False)
            # Other creators' projects and agents go back to them, with room
            # made for clashing keys and names first (the delete below would
            # otherwise trip their personal unique indexes).
            collab_queries.release_team_rows(db, orphaned_team_ids)
            db.query(Team).filter(Team.id.in_(orphaned_team_ids)).delete(
                synchronize_session=False
            )

        # (Billing rows — subscriptions / billing_events — were removed above by
        # the user-delete hook when the billing overlay is present.)

        # 7. Finally, delete the User
        db.query(User).filter(User.id == user_id).delete(synchronize_session=False)

        # Commit the transaction
        db.commit()
        logger.info(f"Successfully deleted user {user_id} and all associated data")

        # Phase 2b extension: tell the `server` process to close every live
        # WS connection owned by this user with 4401 "credential_revoked", so
        # the daemon (and any other WS clients) drop within milliseconds —
        # instead of waiting for the next REST heartbeat to bounce off
        # Phase 1's FK handler. Fire-and-forget HTTP POST: the DB delete has
        # already committed, so a bridge failure only delays the WS teardown
        # (PR #45's reactive bouncer still catches the next REST write). See
        # plans/bugs/p0-agent-jwt-no-db-validation.md (Phase 2b extension).
        try:
            from backend.broadcast_bridge import post_close_user

            post_close_user(str(user_id))
        except Exception:
            # Bridge failure must not surface as a delete failure; the user is
            # already gone from the DB. post_close_user logs its own metric.
            logger.exception(
                "post_close_user raised after delete_user_account commit (user=%s)",
                user_id,
            )

    except Exception as e:
        # Rollback on any error
        db.rollback()
        logger.error(f"Failed to delete user {user_id}: {str(e)}")
        raise


def delete_agent_instance(db: Session, instance_id: UUID, user_id: UUID) -> bool:
    """Soft delete an agent instance. Owner or project admin."""

    instance = get_managed_instance(db, instance_id, user_id)

    if not instance:
        return False

    # Signal any listening headless process to terminate before wiping messages.
    _notify_terminate(db, instance_id)

    # Delete related messages to save space
    db.query(Message).filter(Message.agent_instance_id == instance_id).delete()

    # Soft delete: mark as DELETED instead of actually deleting
    instance.status = AgentStatus.DELETED
    db.commit()

    return True


def update_agent_instance_name(
    db: Session, instance_id: UUID, user_id: UUID, name: str
) -> AgentInstanceResponse | None:
    """Rename an agent instance. Owner or project admin."""

    instance = get_managed_instance(db, instance_id, user_id, load_agent_type=True)

    if not instance:
        return None

    instance.name = name
    db.commit()
    db.refresh(instance)

    # Get message stats for this single instance
    message_stats = _get_instance_message_stats(db, [instance.id])

    # Return the updated instance in the standard format
    return format_agent_instance(instance, message_stats)


def update_agent_instance_pinned(
    db: Session, instance_id: UUID, user_id: UUID, pinned: bool
) -> AgentInstanceResponse | None:
    """Pin or unpin an agent instance. Owner or project admin — the pin is a
    property of the session, not of whoever is looking at it.

    Re-pinning an already-pinned instance preserves the original timestamp,
    so the shared pin order remains stable across redundant client requests.
    """

    instance = get_managed_instance(db, instance_id, user_id, load_agent_type=True)

    if not instance:
        return None

    if pinned and instance.pinned_at is None:
        instance.pinned_at = datetime.now(timezone.utc)
    elif not pinned:
        instance.pinned_at = None

    db.commit()
    db.refresh(instance)

    message_stats = _get_instance_message_stats(db, [instance.id])
    return format_agent_instance(instance, message_stats)


def link_instance_to_task(
    db: Session, instance_id: UUID, user_id: UUID, task_id: UUID | None
) -> AgentInstanceResponse | None:
    """Stamp (or clear) agent_instances.task_id — the §8b late link.

    The before_flush listener in shared.database.tasks re-evaluates the
    linked task's status on this commit, so a task linked to an already-
    ACTIVE instance moves to in_progress here. None = instance or task
    not found / not the user's.
    """
    from .task_queries import get_task

    instance = get_managed_instance(db, instance_id, user_id, load_agent_type=True)
    if instance is None:
        return None
    if task_id is not None:
        task = get_task(db, user_id, task_id, sharing=True)
        if task is None:
            return None
        # Linking writes to the task's board too (its status follows the
        # session), so the caller needs editor there as well as here.
        access.require(access.task_role(db, user_id, task), "editor")

    instance.task_id = task_id
    db.commit()
    db.refresh(instance)

    message_stats = _get_instance_message_stats(db, [instance.id])
    return format_agent_instance(instance, message_stats)


def move_instance_to_project(
    db: Session, instance_id: UUID, user_id: UUID, project_id: UUID | None
) -> AgentInstanceResponse | None:
    """Re-file a session under another project, or under No project (``None``).

    The explicit counterpart of the register-time auto-match: how a session
    that landed unfiled (its project was deleted, it ran in a folder that was
    linked later, …) gets adopted, one at a time. Manage rights on the session
    (owner or project admin) and ``editor`` on the destination's sessions
    scope — filing a session onto a board is contributing to it, the same
    floor as linking one's machine to the project. ``None`` clears the link.
    Returns None when the session or the target is invisible.
    """
    from .task_queries import get_accessible_project

    instance = get_managed_instance(db, instance_id, user_id, load_agent_type=True)
    if instance is None:
        return None
    if project_id is not None:
        target = get_accessible_project(
            db,
            user_id,
            project_id,
            sharing=True,
            minimum="editor",
            grant_scope="sessions",
        )
        if target is None:
            return None
        # Filing a session is live work on that project: an archived match is
        # no longer stale (the same self-heal rule the register path applies).
        if target.is_archived:
            target.is_archived = False
            target.archived_at = None

    instance.project_id = project_id
    db.commit()
    db.refresh(instance)

    message_stats = _get_instance_message_stats(db, [instance.id])
    return format_agent_instance(instance, message_stats)


# `task_relations` order, strongest first (see TaskSessionRelationLiteral).
TASK_SESSION_RELATIONS: tuple[TaskSessionRelationLiteral, ...] = (
    "linked",
    "created",
    "updated",
    "commented",
    "referenced",
)


def _activity_instance_id(details: dict | None) -> UUID | None:
    raw = (details or {}).get("agent_instance_id")
    try:
        return UUID(str(raw)) if raw else None
    except ValueError:
        return None


def _task_session_relations(db: Session, task: Task) -> dict[UUID, set[str]]:
    """Every session the task's record names, and how.

    Read from what is already stored, nothing new: the sessions filed under
    the task (`task_id`), the one it was created in, the ones that commented,
    and the ones its activity rows carry (`vicoa task update` inside a
    session, or the status following a linked session). Not access-filtered —
    the caller narrows the ids to the sessions the viewer may open.
    """
    relations: dict[UUID, set[str]] = defaultdict(set)
    for (instance_id,) in db.query(AgentInstance.id).filter(
        AgentInstance.task_id == task.id
    ):
        relations[instance_id].add("linked")
    if task.created_in_instance_id is not None:
        relations[task.created_in_instance_id].add("created")
    for (instance_id,) in (
        db.query(TaskComment.agent_instance_id)
        .filter(
            TaskComment.task_id == task.id,
            TaskComment.agent_instance_id.isnot(None),
            TaskComment.deleted_at.is_(None),
        )
        .distinct()
    ):
        relations[instance_id].add("commented")
    for action, details in db.query(TaskActivity.action, TaskActivity.details).filter(
        TaskActivity.task_id == task.id
    ):
        instance_id = _activity_instance_id(details)
        if instance_id is None:
            continue
        if action in ("created", "referenced"):
            relations[instance_id].add(action)
        else:
            relations[instance_id].add("updated")
    return relations


def _recency(row: AgentInstanceResponse) -> datetime:
    """When the session last did anything, comparable across rows (the columns
    mix naive-UTC and aware values)."""
    at = row.latest_message_at or row.started_at
    return at if at.tzinfo is not None else at.replace(tzinfo=timezone.utc)


def list_task_instances(
    db: Session, user_id: UUID, task: Task, *, related: bool = False
) -> list[TaskSessionResponse]:
    """The sessions on a task's Sessions list.

    By default only the sessions filed under the task (``task_id``, the §8b
    link), most recently started first — what the timeline draws as session
    cards. With ``related``, every session the task's record names (see
    `_task_session_relations`), most recently active first: the list you look
    a session up in to carry on in it.

    Either way the caller's own sessions plus any shared to them (directly or
    through a project grant covering sessions), soft-deleted rows skipped, and
    a shared row redacted as every other session list redacts it. The caller
    is expected to have resolved the task itself through the task lens first.
    """
    relations: dict[UUID, set[str]] | None = None
    if related:
        relations = _task_session_relations(db, task)
        if not relations:
            return []
        scope = AgentInstance.id.in_(list(relations))
    else:
        scope = AgentInstance.task_id == task.id
    instances = (
        db.query(AgentInstance)
        .filter(
            scope,
            or_(
                AgentInstance.user_id == user_id,
                AgentInstance.id.in_(access.shared_instance_select(user_id)),
            ),
            AgentInstance.status != AgentStatus.DELETED,
        )
        .options(
            joinedload(AgentInstance.agent_type),
            # live_state compares against the machine heartbeat; joinedload it
            # here so each row doesn't fire an extra query.
            joinedload(AgentInstance.machine),
        )
        .order_by(desc(AgentInstance.started_at))
        .all()
    )
    if not instances:
        return []

    message_stats = _get_instance_message_stats(db, [i.id for i in instances])
    rows: list[TaskSessionResponse] = []
    for instance in instances:
        names = relations[instance.id] if relations is not None else {"linked"}
        rows.append(
            TaskSessionResponse(
                # The field values, not `model_dump()`: that runs the datetime
                # serializers, so each timestamp would be serialized twice and
                # reach the client as "...+00:00Z", which no browser parses.
                **dict(format_agent_instance(instance, message_stats)),
                task_relations=[r for r in TASK_SESSION_RELATIONS if r in names],
            )
        )
    _apply_grantee_view(db, user_id, instances, rows)
    if related:
        rows.sort(key=_recency, reverse=True)
    return rows


def get_message_by_id(db: Session, message_id: UUID, user_id: UUID) -> dict | None:
    """
    Get a single message by ID with user authorization check.
    Returns the message data if authorized, None if not found or unauthorized.
    """
    message = db.query(Message).filter(Message.id == message_id).first()

    if not message:
        return None

    instance, access = _require_instance_access(
        db, message.agent_instance_id, user_id, InstanceAccessLevel.READ
    )

    if not instance or not access:
        return None

    # Get sender information if it's a user message
    sender_user = None
    if message.sender_user_id:
        sender_user = db.query(User).filter(User.id == message.sender_user_id).first()

    data = _message_to_dict(message, sender_user)
    if instance.user_id != user_id:
        # Display names only on a shared session (§10.4).
        data["sender_user_email"] = None
    return data


def get_instance_messages(
    db: Session,
    instance_id: UUID,
    user_id: UUID,
    limit: int = 50,
    before_message_id: UUID | None = None,
    after_message_id: UUID | None = None,
) -> list[MessageResponse] | None:
    """
    Get paginated messages for an agent instance using cursor-based pagination.
    Returns list of messages if authorized, None if not found or unauthorized.

    `after_message_id` is the poll watermark for someone watching a session
    shared with them (they get no WebSocket until P6): the `limit` messages
    newer than that one, oldest first, so a steady-state poll is an empty
    list. Same (created_at, id) cursor as the public share viewer.
    """
    # Verify instance belongs to user
    instance, access = _require_instance_access(
        db, instance_id, user_id, InstanceAccessLevel.READ
    )

    if not instance or not access:
        return None
    include_email = instance.user_id == user_id

    # Build message query
    messages_query = (
        db.query(Message)
        .options(joinedload(Message.sender_user))
        .filter(Message.agent_instance_id == instance_id)
    )

    if after_message_id is not None:
        cursor = (
            db.query(Message.created_at, Message.id)
            .filter(
                Message.id == after_message_id,
                Message.agent_instance_id == instance_id,
            )
            .first()
        )
        if cursor is None:
            return []
        newer = (
            messages_query.filter(
                or_(
                    Message.created_at > cursor.created_at,
                    (Message.created_at == cursor.created_at)
                    & (Message.id > cursor.id),
                )
            )
            .order_by(Message.created_at.asc(), Message.id.asc())
            .limit(limit)
            .all()
        )
        return [_message_to_response(m, include_email=include_email) for m in newer]

    # If cursor provided, get messages before that message
    if before_message_id:
        cursor_message = (
            db.query(Message.created_at).filter(Message.id == before_message_id).first()
        )
        if cursor_message:
            messages_query = messages_query.filter(
                Message.created_at < cursor_message.created_at
            )

    # Order by created_at DESC and apply limit
    messages = messages_query.order_by(desc(Message.created_at)).limit(limit).all()

    # Reverse to get chronological order
    messages = list(reversed(messages))

    # Convert to MessageResponse objects
    return [_message_to_response(msg, include_email=include_email) for msg in messages]


CATCHUP_MAX_MESSAGES = 500


def _message_to_dict(msg: Message, sender_user: User | None) -> dict:
    """Shared dict shape for SSE message events (matches get_message_by_id)."""
    return {
        "id": str(msg.id),
        "agent_instance_id": str(msg.agent_instance_id),
        "sender_type": msg.sender_type.value,
        "sender_user_id": str(msg.sender_user_id) if msg.sender_user_id else None,
        "sender_user_email": sender_user.email if sender_user else None,
        "sender_user_display_name": sender_user.display_name if sender_user else None,
        "content": msg.content,
        "created_at": msg.created_at.isoformat() + "Z",
        "requires_user_input": msg.requires_user_input,
        "message_metadata": msg.message_metadata,
    }


def get_messages_after_id(
    db: Session,
    instance_id: UUID,
    user_id: UUID,
    after_message_id: UUID | None,
    limit: int = CATCHUP_MAX_MESSAGES,
) -> list[dict]:
    """Return messages newer than after_message_id for SSE delivery.

    Uses (created_at, id) cursor ordering to handle same-millisecond writes.
    Returns plain dicts so the SSE generator can json.dumps() them directly.
    Bounded by ``limit`` to prevent flooding on a chatty catch-up.

    When ``after_message_id`` is None (brand-new session, no prior messages),
    all messages for the instance are returned — same dict shape, ready to yield.

    Returns an empty list when the cursor message is not found in this instance,
    when the user lacks access, or when no messages are newer than the cursor.
    """
    instance, access = _require_instance_access(
        db, instance_id, user_id, InstanceAccessLevel.READ
    )
    if not instance or not access:
        return []

    if after_message_id is None:
        messages = (
            db.query(Message)
            .options(joinedload(Message.sender_user))
            .filter(Message.agent_instance_id == instance_id)
            .order_by(Message.created_at.asc(), Message.id.asc())
            .limit(limit)
            .all()
        )
        return [_message_to_dict(msg, msg.sender_user) for msg in messages]

    # Cursor lookup is scoped to this instance: a stale or cross-instance cursor
    # must not leak rows from another conversation.
    cursor = (
        db.query(Message.created_at, Message.id)
        .filter(
            Message.id == after_message_id,
            Message.agent_instance_id == instance_id,
        )
        .first()
    )
    if not cursor:
        return []

    cursor_ts, cursor_id = cursor.created_at, cursor.id

    messages = (
        db.query(Message)
        .options(joinedload(Message.sender_user))
        .filter(Message.agent_instance_id == instance_id)
        .filter(
            or_(
                Message.created_at > cursor_ts,
                (Message.created_at == cursor_ts) & (Message.id > cursor_id),
            )
        )
        .order_by(Message.created_at.asc(), Message.id.asc())
        .limit(limit)
        .all()
    )

    return [_message_to_dict(msg, msg.sender_user) for msg in messages]


def get_latest_message_id(
    db: Session,
    instance_id: UUID,
    user_id: UUID,
) -> UUID | None:
    """Return the ID of the most recent message for instance_id, or None.

    Used by SSE generators to initialise the cursor when the client connects
    without a prior ``last_message_id`` so new messages can be tracked.
    Returns None when the user lacks access or there are no messages yet.
    """
    instance, access = _require_instance_access(
        db, instance_id, user_id, InstanceAccessLevel.READ
    )
    if not instance or not access:
        return None
    row = (
        db.query(Message.id)
        .filter(Message.agent_instance_id == instance_id)
        .order_by(Message.created_at.desc(), Message.id.desc())
        .first()
    )
    return row[0] if row else None


def get_instance_status(db: Session, instance_id: UUID, user_id: UUID) -> str | None:
    """Return the current status string for an instance, or None if not found / no access.

    Used by SSE generators to detect terminal states after a wake with no new messages.
    """
    instance, access = _require_instance_access(
        db, instance_id, user_id, InstanceAccessLevel.READ
    )
    if not instance or not access:
        return None
    s = instance.status
    return s.value if hasattr(s, "value") else str(s)


def get_instance_git_diff(db: Session, instance_id: UUID, user_id: UUID) -> dict | None:
    """
    Get the git diff for an agent instance with user authorization check.
    Returns the git diff data if authorized, None if not found or unauthorized.
    """
    instance, access = _require_instance_access(
        db, instance_id, user_id, InstanceAccessLevel.READ
    )

    if not instance or not access:
        return None

    return {"instance_id": str(instance.id), "git_diff": instance.git_diff}


def create_user_message_with_access(
    db: Session,
    instance_id: UUID,
    user_id: UUID,
    content: str,
    mark_as_read: bool = False,
) -> Message:
    """Create a user-authored message after validating write access.

    Returns the ORM `Message` so the caller can build both the API response
    and the realtime `update` envelope from the same row before committing
    (websocket-migration §4 Phase 3).
    """

    instance, level = get_instance_and_access(db, instance_id, user_id)
    if not instance or level is None:
        raise ValueError("Agent instance not found")

    if level != InstanceAccessLevel.WRITE:
        raise PermissionError("Read-only access to this session")

    message = Message(
        agent_instance_id=instance.id,
        sender_type=SenderType.USER,
        sender_user_id=user_id,
        content=content,
        requires_user_input=False,
    )
    db.add(message)
    db.flush()
    db.refresh(message)

    # Only claim the session is working if something is actually there to work.
    #
    # This used to be unconditional, which meant sending a message to a dead
    # session flipped it back to ACTIVE — so the user's own message is what made
    # the corpse render a "working" spinner, forever. A terminal session is only
    # revived when its agent is still heartbeating (e.g. the user archived a
    # live session and then wrote to it); otherwise it stays terminal and the
    # client surfaces it as stopped rather than busy.
    if instance.status not in _TERMINAL_STATUSES or is_fresh(
        instance.last_heartbeat_at
    ):
        instance.status = AgentStatus.ACTIVE
    withdraw_archive_after_turn(instance)
    if mark_as_read:
        instance.last_read_message_id = message.id

    return message


def cancel_user_message(db: Session, message_id: UUID) -> bool:
    """Stamp `message_metadata["queue"]` as cancelled, unless already consumed.

    Server-side `jsonb_set` so concurrent writers never clobber each other's
    metadata keys outside `queue`. Skips the update (via the WHERE clause)
    when `queue.status` is already `"consumed"` — a race between the user
    cancelling a queued message and the agent picking it up must leave the
    consumption as the terminal state (mirror image of
    `servers.shared.db.queries.mark_message_consumed`'s cancelled guard).
    Only USER-sent messages may be cancelled.

    `message_metadata` defaults to Python `None`, and this JSONB column does
    not set `none_as_null=True`, so "no metadata yet" is stored as the JSON
    scalar `null`, not SQL NULL — `coalesce()` alone does not catch that.
    `jsonb_typeof(...) == "object"` is the guard that works for both SQL NULL
    and JSON null (and any other non-object shape), falling back to `{}`
    before `jsonb_set` writes the `queue` key. Copied verbatim (guard swapped)
    from `mark_message_consumed`, which verified this against a real Postgres
    instance — do not reintroduce `coalesce()` here.

    Returns True iff a row was updated (the message existed, was USER-sent,
    and was not already consumed).
    """
    now = datetime.now(timezone.utc).isoformat()
    stmt = (
        update(Message)
        .where(
            Message.id == message_id,
            Message.sender_type == SenderType.USER,
            Message.message_metadata[("queue", "status")].astext.is_distinct_from(
                "consumed"
            ),
        )
        .values(
            message_metadata=func.jsonb_set(
                case(
                    (
                        func.jsonb_typeof(Message.message_metadata) == "object",
                        Message.message_metadata,
                    ),
                    else_=cast({}, JSONB),
                ),
                "{queue}",
                cast({"status": "cancelled", "cancelled_at": now}, JSONB),
            )
        )
    )
    result = db.execute(stmt)
    db.flush()
    return result.rowcount > 0


def cancel_queued_session_messages(db: Session, instance_id: UUID) -> list[Message]:
    waiting = db.scalars(
        select(Message.id).where(
            Message.agent_instance_id == instance_id,
            Message.sender_type == SenderType.USER,
            written_by_a_session(),
            Message.message_metadata[("queue", "status")].astext == "queued",
        )
    ).all()
    cancelled = [id_ for id_ in waiting if cancel_user_message(db, id_)]
    return list(db.scalars(select(Message).where(Message.id.in_(cancelled))))


def steer_user_message(db: Session, message_id: UUID) -> bool:
    """Stamp `message_metadata["queue"]` as steer-requested, only while queued.

    The user asked for a message still waiting in the queue to be delivered
    into the agent's *running* turn instead of after it. This only flips the
    status (`queued` -> `steer`); the daemon owns the actual delivery and
    settles the row afterwards — `consumed` (with `steered: true`) once the
    agent took it mid-turn, or back to `queued` via
    `servers.shared.db.queries.requeue_user_message` when the turn could not
    be steered. The strict `== "queued"` guard (rather than the cancel path's
    `is distinct from "consumed"`) is deliberate: a message the daemon already
    picked up, cancelled, or is already steering must not be re-stamped.

    Same `jsonb_typeof` guard as `cancel_user_message` — see that docstring
    for why `coalesce()` is not enough. Returns True iff a row was updated.
    """
    now = datetime.now(timezone.utc).isoformat()
    stmt = (
        update(Message)
        .where(
            Message.id == message_id,
            Message.sender_type == SenderType.USER,
            Message.message_metadata[("queue", "status")].astext == "queued",
        )
        .values(
            message_metadata=func.jsonb_set(
                case(
                    (
                        func.jsonb_typeof(Message.message_metadata) == "object",
                        Message.message_metadata,
                    ),
                    else_=cast({}, JSONB),
                ),
                "{queue}",
                cast({"status": "steer", "steer_requested_at": now}, JSONB),
            )
        )
    )
    result = db.execute(stmt)
    db.flush()
    return result.rowcount > 0


# ============================================================================
# Message attachment queries
# ============================================================================


def create_attachment(
    db: Session,
    *,
    attachment_id: UUID,
    user_id: UUID,
    instance_id: UUID,
    s3_key: str,
    mime_type: str,
    size_bytes: int,
    width: int | None,
    height: int | None,
    original_filename: str | None,
) -> MessageAttachment:
    """Record an uploaded attachment, pending attachment to a message at send time.

    Requires WRITE access to the instance (uploaders are about to send a
    message there). Raises ValueError when the instance is missing or the
    user lacks access — indistinguishable on purpose, like message sends.
    """
    instance, _ = _require_instance_access(
        db, instance_id, user_id, InstanceAccessLevel.WRITE
    )
    if not instance:
        raise ValueError("Agent instance not found")

    attachment = MessageAttachment(
        id=attachment_id,
        user_id=user_id,
        agent_instance_id=instance_id,
        s3_key=s3_key,
        mime_type=mime_type,
        size_bytes=size_bytes,
        width=width,
        height=height,
        original_filename=original_filename,
    )
    db.add(attachment)
    db.flush()
    return attachment


def get_attachment_for_user(
    db: Session, attachment_id: UUID, user_id: UUID
) -> MessageAttachment | None:
    """Fetch an attachment the user may view: their own upload, or any
    upload in an instance they have (at least read) access to."""
    attachment = (
        db.query(MessageAttachment)
        .filter(MessageAttachment.id == attachment_id)
        .first()
    )
    if not attachment:
        return None
    if attachment.user_id == user_id:
        return attachment
    _, access = get_instance_and_access(db, attachment.agent_instance_id, user_id)
    if access is None:
        return None
    return attachment


def bind_attachments_to_message(
    db: Session,
    *,
    attachment_ids: list[UUID],
    user_id: UUID,
    message: Message,
) -> list[dict]:
    """Bind the user's uploaded attachments to a just-created message and
    stamp the denormalized display copy into message_metadata["attachments"]
    (pre-commit, so the realtime envelope and API response carry it).

    Raises ValueError if any id is missing, foreign, for another instance,
    or already bound to a message.
    """
    rows = (
        db.query(MessageAttachment)
        .filter(
            MessageAttachment.id.in_(attachment_ids),
            MessageAttachment.user_id == user_id,
            MessageAttachment.agent_instance_id == message.agent_instance_id,
            MessageAttachment.message_id.is_(None),
        )
        .all()
    )
    by_id = {row.id: row for row in rows}
    if len(by_id) != len(set(attachment_ids)):
        raise ValueError("Attachment not found or already attached")

    attachments_meta: list[dict] = []
    for attachment_id in attachment_ids:
        row = by_id[attachment_id]
        row.message_id = message.id
        attachments_meta.append(
            {
                "id": str(row.id),
                "mime_type": row.mime_type,
                "size_bytes": row.size_bytes,
                "width": row.width,
                "height": row.height,
                "filename": row.original_filename,
            }
        )

    message.message_metadata = {
        **(message.message_metadata or {}),
        "attachments": attachments_meta,
    }
    db.flush()
    return attachments_meta


# ============================================================================
# Team queries
# ============================================================================


class InstanceNotFoundError(LookupError):
    """The session doesn't exist or isn't visible to the caller (→ 404).
    Distinct from ValueError, which the share endpoints map to 400 for
    validation problems — the two must not share a status."""


def _require_share_manager(
    db: Session, instance_id: UUID, user_id: UUID
) -> AgentInstance:
    """Session shares are managed by the owner or a project admin (§2's role
    ladder: admin "+ manage grants"). Invisible ⇒ InstanceNotFoundError (404);
    visible but below admin ⇒ PermissionError (403)."""
    instance = (
        db.query(AgentInstance)
        .options(joinedload(AgentInstance.user))
        .filter(AgentInstance.id == instance_id)
        .first()
    )
    if not instance:
        raise InstanceNotFoundError("Agent instance not found")
    role = access.instance_role(db, user_id, instance)
    if role is None:
        raise InstanceNotFoundError("Agent instance not found")
    if not access.role_at_least(role, "admin"):
        raise PermissionError("Only the owner or a project admin can manage access")
    return instance


class ShareNotFoundError(LookupError):
    """No such share on this session (→ 404)."""


def _share_seat_check(
    db: Session,
    instance: AgentInstance,
    acting_user_id: UUID,
    *,
    user_id: UUID | None,
    email: str | None,
) -> None:
    """A WRITE share of one session is an outside editor on that session, so
    it takes a seat exactly like an editor project grant (§6, D-C). The payer
    is the session's owner. READ shares are free, and a team share rides on
    the team's own seats — neither reaches here."""
    collab_queries.check_seat(
        db,
        instance.user_id,
        CAPABILITY_GRANT_WRITE,
        collab_queries.seat_key(user_id, email),
        {
            "agent_instance_id": str(instance.id),
            "role": "editor",
            "principal_type": "user",
            "principal_id": str(user_id) if user_id else None,
            "acting_user_id": str(acting_user_id),
        },
    )


def _team_share_response(
    share: TeamInstanceAccess, member_count: int
) -> InstanceShareResponse:
    team = share.team
    return InstanceShareResponse(
        id=str(share.id),
        principal_type="team",
        access=share.access,
        team_id=str(share.team_id),
        display_name=team.name if team else None,
        avatar_image_uri=team.avatar_image_uri if team else None,
        member_count=member_count,
        created_at=share.created_at,
        updated_at=share.updated_at,
    )


def _team_member_counts(db: Session, team_ids: list[UUID]) -> dict[UUID, int]:
    if not team_ids:
        return {}
    return {
        team_id: int(n)
        for team_id, n in db.query(TeamMember.team_id, func.count(TeamMember.id))
        .filter(TeamMember.team_id.in_(team_ids), TeamMember.status != "removed")
        .group_by(TeamMember.team_id)
    }


def get_instance_shares(
    db: Session, instance_id: UUID, user_id: UUID
) -> list[InstanceShareResponse]:
    """The owner row, then per-person shares, then team shares."""
    instance = _require_share_manager(db, instance_id, user_id)

    shares = (
        db.query(UserInstanceAccess)
        .options(joinedload(UserInstanceAccess.user))
        .filter(UserInstanceAccess.agent_instance_id == instance_id)
        .order_by(UserInstanceAccess.created_at.asc())
        .all()
    )
    team_shares = (
        db.query(TeamInstanceAccess)
        .options(joinedload(TeamInstanceAccess.team))
        .filter(TeamInstanceAccess.agent_instance_id == instance_id)
        .order_by(TeamInstanceAccess.created_at.asc())
        .all()
    )
    counts = _team_member_counts(db, [s.team_id for s in team_shares])

    results: list[InstanceShareResponse] = [_instance_owner_share_response(instance)]
    results.extend(_instance_access_to_response(share) for share in shares)
    results.extend(
        _team_share_response(share, counts.get(share.team_id, 0))
        for share in team_shares
    )
    return results


def add_instance_share(
    db: Session,
    instance_id: UUID,
    user_id: UUID,
    access_level: InstanceAccessLevel,
    *,
    email: str | None = None,
    team_id: UUID | None = None,
) -> InstanceShareResponse:
    """Share one session with a person (by address) or with a team.

    A team must be one the caller is an active member of — the same rule as a
    project grant to a team, so nobody can point a session at a team they
    cannot see. WRITE to a *person* is metered (`_share_seat_check`).
    """
    instance = _require_share_manager(db, instance_id, user_id)

    if team_id is not None:
        if access.team_role(db, user_id, team_id) is None:
            raise LookupError("Team not found")
        existing_team = (
            db.query(TeamInstanceAccess)
            .filter(
                TeamInstanceAccess.agent_instance_id == instance_id,
                TeamInstanceAccess.team_id == team_id,
            )
            .first()
        )
        if existing_team:
            raise ValueError("This team already has access to the session")
        team_share = TeamInstanceAccess(
            agent_instance_id=instance_id,
            team_id=team_id,
            access=access_level,
            granted_by_user_id=user_id,
        )
        db.add(team_share)
        db.flush()
        notify_access_changed(db, team_member_ids(db, team_id), instance_id=instance_id)
        db.refresh(team_share)
        counts = _team_member_counts(db, [team_id])
        return _team_share_response(team_share, counts.get(team_id, 0))

    normalized_email = _normalize_email(email or "")
    if not normalized_email:
        # Never match on a blank address: some accounts have `email = ''`
        # (Apple relay withheld), and '' would resolve to one of them.
        raise ValueError("Email is required")
    owner_email = instance.user.email if instance.user else None
    if owner_email and _normalize_email(owner_email) == normalized_email:
        raise ValueError("Owner already has full access")

    existing = (
        db.query(UserInstanceAccess)
        .filter(
            UserInstanceAccess.agent_instance_id == instance_id,
            func.lower(UserInstanceAccess.shared_email) == normalized_email,
        )
        .first()
    )

    if existing:
        raise ValueError("This email already has access to the session")

    target_user = _get_user_by_email(db, normalized_email)
    if access_level == InstanceAccessLevel.WRITE:
        _share_seat_check(
            db,
            instance,
            user_id,
            user_id=target_user.id if target_user else None,
            email=normalized_email,
        )

    share = UserInstanceAccess(
        agent_instance_id=instance_id,
        shared_email=(email or "").strip(),
        user_id=target_user.id if target_user else None,
        access=access_level,
        granted_by_user_id=user_id,
    )
    db.add(share)
    db.flush()
    if target_user:
        share.user = target_user
        notify_access_changed(db, [target_user.id], instance_id=instance_id)

    return _instance_access_to_response(share)


def update_instance_share(
    db: Session,
    instance_id: UUID,
    user_id: UUID,
    access_id: UUID,
    access_level: InstanceAccessLevel,
) -> InstanceShareResponse:
    """Change a person's or a team's READ/WRITE on one session. Moving a
    person to WRITE is metered like creating a WRITE share."""
    instance = _require_share_manager(db, instance_id, user_id)

    share = (
        db.query(UserInstanceAccess)
        .options(joinedload(UserInstanceAccess.user))
        .filter(
            UserInstanceAccess.id == access_id,
            UserInstanceAccess.agent_instance_id == instance_id,
        )
        .first()
    )
    if share is not None:
        if (
            access_level == InstanceAccessLevel.WRITE
            and share.access != InstanceAccessLevel.WRITE
        ):
            _share_seat_check(
                db,
                instance,
                user_id,
                user_id=share.user_id,
                email=share.shared_email,
            )
        share.access = access_level
        # An explicit level ends a lapse: whoever manages the session decided.
        share.lapsed_at = None
        db.flush()
        notify_access_changed(db, [share.user_id], instance_id=instance_id)
        return _instance_access_to_response(share)

    team_share = (
        db.query(TeamInstanceAccess)
        .options(joinedload(TeamInstanceAccess.team))
        .filter(
            TeamInstanceAccess.id == access_id,
            TeamInstanceAccess.agent_instance_id == instance_id,
        )
        .first()
    )
    if team_share is None:
        raise ShareNotFoundError("Share not found")
    team_share.access = access_level
    db.flush()
    notify_access_changed(
        db, team_member_ids(db, team_share.team_id), instance_id=instance_id
    )
    counts = _team_member_counts(db, [team_share.team_id])
    return _team_share_response(team_share, counts.get(team_share.team_id, 0))


def remove_instance_share(
    db: Session, instance_id: UUID, user_id: UUID, access_id: UUID
) -> None:
    """Revoke a person's or a team's share of one session."""
    _require_share_manager(db, instance_id, user_id)

    share = (
        db.query(UserInstanceAccess)
        .filter(
            UserInstanceAccess.id == access_id,
            UserInstanceAccess.agent_instance_id == instance_id,
        )
        .first()
    )
    if share is not None:
        notify_access_changed(db, [share.user_id], instance_id=instance_id)
        db.delete(share)
        return

    team_share = (
        db.query(TeamInstanceAccess)
        .filter(
            TeamInstanceAccess.id == access_id,
            TeamInstanceAccess.agent_instance_id == instance_id,
        )
        .first()
    )
    if team_share is None:
        raise ShareNotFoundError("Share not found")
    notify_access_changed(
        db, team_member_ids(db, team_share.team_id), instance_id=instance_id
    )
    db.delete(team_share)
