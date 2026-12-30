import asyncio
import hashlib
import json
import time
import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from shared import access
from shared.database import (
    AgentInstance,
    AgentStatus,
    Machine,
    MachineAgentModels,
    Message,
    MessageAttachment,
    SenderType,
    AgentType,
)
from shared.websocket import (
    build_instance_update,
    build_machine_update,
    build_new_message_update,
)
from protocol.agent_models import (
    carry_over_fields,
    merge_into,
    normalize_model_entries,
)
from protocol.session_messages import (
    ANSWERS,
    parse_session_message,
)
from shared.agent_instructions import agent_instructions
from shared.agent_profile_resolution import usable_profile_filter
from shared.database.agent_chats import home_name_in
from shared.database.agent_instances import (
    lock_for_metadata,
    note_open_prompt,
    note_runner_exited,
    withdraw_archive_after_turn,
)
from shared.database.agent_profile_models import AgentProfile
from shared.database.session_messages import (
    not_written_by_a_session,
    sender_metadata,
)
from shared.database.session import SessionLocal
from shared.database.utils import sanitize_git_diff
from shared.llms import generate_conversation_title
from sqlalchemy import case, cast, func, or_, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session, attributes
from fastmcp import Context

logger = logging.getLogger(__name__)


def create_or_get_agent_type(db: Session, name: str, user_id: str) -> AgentType:
    """Create or get a non-deleted agent type by name for a specific user"""
    # Normalize name to lowercase for consistent storage
    normalized_name = name.lower()

    # Only look for non-deleted agent types
    agent_type = (
        db.query(AgentType)
        .filter(
            AgentType.name == normalized_name,
            AgentType.user_id == UUID(user_id),
            AgentType.is_deleted.is_(False),
        )
        .first()
    )
    if not agent_type:
        agent_type = AgentType(
            name=normalized_name,
            user_id=UUID(user_id),
            is_active=True,
            is_deleted=False,  # Explicitly set to False for new agents
        )
        db.add(agent_type)
        db.flush()  # Flush to get the agent type ID
    return agent_type


def create_agent_instance(
    db: Session, agent_type_id: UUID | None, user_id: str
) -> AgentInstance:
    """Create a new agent instance"""
    instance = AgentInstance(
        agent_type_id=agent_type_id, user_id=UUID(user_id), status=AgentStatus.ACTIVE
    )
    db.add(instance)
    return instance


def get_agent_instance(db: Session, instance_id: str | UUID) -> AgentInstance | None:
    """Get an agent instance by ID.

    Raises:
        ValueError: If ``instance_id`` is not a UUID. Left to Postgres, the
            ``::UUID`` cast fails as a DataError and every caller turns that
            into a 500. The usual culprit is a short id prefix, which no
            Vicoa surface accepts: only the full UUID names a session.
    """
    if not isinstance(instance_id, UUID):
        try:
            instance_id = UUID(instance_id)
        except ValueError:
            raise ValueError(
                "Invalid agent_instance_id format: must be a valid UUID, "
                f"got '{instance_id}'"
            ) from None
    return db.query(AgentInstance).filter(AgentInstance.id == instance_id).first()


def get_instance_status_by_id(db: Session, instance_id: UUID) -> str | None:
    """Return the current status string for an instance, or None if not found.

    No user-scoping — callers must have already verified ownership.
    Used by SSE generators to detect terminal states.
    """
    inst = (
        db.query(AgentInstance.status).filter(AgentInstance.id == instance_id).first()
    )
    if inst is None:
        return None
    s = inst.status
    return s.value if hasattr(s, "value") else str(s)


def get_latest_message_id_for_instance(
    db: Session,
    instance_id: UUID,
) -> UUID | None:
    """Return the ID of the most recent message for instance_id, or None.

    No user-scoping — callers must have already verified ownership.
    Used by SSE generators to initialise the cursor when the client connects
    without a prior ``last_message_id``.
    """
    row = (
        db.query(Message.id)
        .filter(Message.agent_instance_id == instance_id)
        .order_by(Message.created_at.desc(), Message.id.desc())
        .first()
    )
    return row[0] if row else None


CATCHUP_MAX_USER_MESSAGES = 500


def get_user_messages_after_id(
    db: Session,
    instance_id: UUID,
    after_message_id: UUID,
) -> list[dict]:
    """Return USER messages newer than after_message_id for the CLI-wrapper SSE stream.

    Uses (created_at, id) cursor ordering to handle same-millisecond writes.
    Returns plain dicts detached from the session. No user-scoping — callers
    must have already verified ownership of the instance.
    """
    from sqlalchemy import or_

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

    msgs = (
        db.query(Message)
        .filter(
            Message.agent_instance_id == instance_id,
            Message.sender_type == SenderType.USER,
            or_(
                Message.created_at > cursor_ts,
                (Message.created_at == cursor_ts) & (Message.id > cursor_id),
            ),
        )
        .order_by(Message.created_at.asc(), Message.id.asc())
        .limit(CATCHUP_MAX_USER_MESSAGES)
        .all()
    )
    return [
        {
            "id": str(m.id),
            "content": m.content,
            "sender_type": m.sender_type.value,
            "agent_instance_id": str(m.agent_instance_id),
            "created_at": m.created_at.isoformat() + "Z",
            "requires_user_input": m.requires_user_input,
        }
        for m in msgs
    ]


# Catch-up page size for `fetch_messages_request` (websocket-migration §2.6).
WS_FETCH_PAGE_LIMIT = 200
# The reconnect watermark re-fetches `created_at >= watermark - safety_window`
# because live frames arrive in commit order, which can lag `created_at` order
# (§2.6). Sized to the DB `statement_timeout` (session.py: 30s) — no message's
# create-to-commit gap can exceed it, so the window covers every inversion.
WS_FETCH_SAFETY_WINDOW = timedelta(seconds=30)


@dataclass
class FetchMessagesResult:
    """Outcome of a `fetch_messages_request` catch-up query.

    `rows` are message bodies in the exact `new-message` live-frame shape so the
    client merges catch-up and live updates by id. `resync_reason`, when set,
    means the cursor could not be served and the client must drop local state
    and re-fetch without a watermark (§2.6 resync escape hatch).
    """

    rows: list[dict]
    has_more: bool
    resync_reason: str | None = None


def fetch_session_messages(
    db: Session,
    instance_id: UUID,
    after: dict | None,
    *,
    include_agent_messages: bool = False,
    page_limit: int = WS_FETCH_PAGE_LIMIT,
) -> FetchMessagesResult:
    """Catch-up fetch of messages for a session (websocket-migration §2.6).

    `after` is the client's cursor: `{"created_at": iso, "id": uuid|None}`.
    With no `id` it is a reconnect watermark — the query re-fetches
    `created_at >= watermark - safety_window` and the client dedupes the
    overlap by id. With an `id` it is a pagination cursor continuing a
    `has_more` response — strict `(created_at, id) >`, no window re-fetch.
    No user-scoping here: the caller verifies instance ownership.

    `include_agent_messages` reflects the caller's scope: session-scoped
    (CLI wrapper) defaults to USER-only since the wrapper *produces* the
    AGENT messages and doesn't need them echoed back; user-scoped clients
    (web / mobile chat) need both to render the full conversation. Live
    `new-message` broadcasts already carry both — without this opt-in, a
    reconnect catch-up silently loses every AGENT message written during
    the disconnect window.
    """
    query = db.query(Message).filter(Message.agent_instance_id == instance_id)
    if not include_agent_messages:
        query = query.filter(Message.sender_type == SenderType.USER)

    if not after or after.get("created_at") is None:
        # No client watermark. User-scoped clients want the tail of history
        # (resync escape hatch §2.6). Session-scoped clients (CLI wrapper)
        # cannot replay already-processed user messages: a cold start or
        # `--resume` carries no in-memory watermark, but the wrapper has
        # been advancing `instance.last_read_message_id` server-side every
        # time it produced an agent reply. Falling back to that cursor
        # restores the legacy `/messages/pending` semantics — without it,
        # the wrapper would inject the entire user-message history into
        # the PTY on every reconnect, freezing Claude under the backlog.
        if not include_agent_messages:
            instance_last_read = (
                db.query(AgentInstance.last_read_message_id)
                .filter(AgentInstance.id == instance_id)
                .scalar()
            )
            if instance_last_read is not None:
                last_read_ts = (
                    db.query(Message.created_at)
                    .filter(Message.id == instance_last_read)
                    .scalar()
                )
                if last_read_ts is not None:
                    query = query.filter(Message.created_at > last_read_ts)
    elif after.get("id") is None:
        # Reconnect watermark: created_at only, widened by the safety window.
        watermark = datetime.fromisoformat(after["created_at"])
        query = query.filter(Message.created_at >= watermark - WS_FETCH_SAFETY_WINDOW)
    else:
        # Pagination cursor: strict (created_at, id) >. The cursor message is
        # looked up for its authoritative created_at; if it no longer exists
        # the client's catch-up state cannot be served — request a resync.
        cursor_id = UUID(after["id"])
        cursor = (
            db.query(Message.created_at)
            .filter(
                Message.id == cursor_id,
                Message.agent_instance_id == instance_id,
            )
            .first()
        )
        if cursor is None:
            return FetchMessagesResult(
                rows=[], has_more=False, resync_reason="missing_history"
            )
        cursor_ts = cursor[0]
        query = query.filter(
            or_(
                Message.created_at > cursor_ts,
                (Message.created_at == cursor_ts) & (Message.id > cursor_id),
            )
        )

    msgs = (
        query.order_by(Message.created_at.asc(), Message.id.asc())
        .limit(page_limit + 1)
        .all()
    )

    has_more = len(msgs) > page_limit
    rows = [build_new_message_update(m)["body"] for m in msgs[:page_limit]]
    return FetchMessagesResult(rows=rows, has_more=has_more)


def fetch_user_instances(
    db: Session,
    user_id: UUID,
    updated_after: str | None,
    *,
    scope: str = "me",
    narrow_foreign: Callable[[dict], dict] | None = None,
) -> list[dict]:
    """Catch-up fetch of a user's agent instances (websocket-migration §2.6).

    `updated_after` is the client's `updated_at` watermark; the query widens it
    by the safety window because `updated_at` is set at flush time and commit
    order can lag it. The mutable-entity merge (replace-if-newer) makes the
    re-fetched overlap harmless. `None` = full fetch. Rows are envelope bodies.

    `scope="all"` adds the sessions shared *to* the user (collaboration §9) —
    by the one resolver the REST list uses, so never a DELETED one — each
    passed through `narrow_foreign` (the grantee view). "me", the default, is
    the owner-only answer every client that predates the param expects.
    """
    query = db.query(AgentInstance)
    if scope == "all":
        query = query.filter(
            or_(
                AgentInstance.user_id == user_id,
                AgentInstance.id.in_(access.shared_instance_select(user_id)),
            )
        )
    else:
        query = query.filter(AgentInstance.user_id == user_id)
    if updated_after is not None:
        floor = datetime.fromisoformat(updated_after) - WS_FETCH_SAFETY_WINDOW
        query = query.filter(AgentInstance.updated_at >= floor)
    instances = query.order_by(AgentInstance.updated_at.asc()).all()
    rows: list[dict] = []
    for inst in instances:
        body = build_instance_update(inst)["body"]
        if inst.user_id != user_id:
            # Never hand out a foreign row un-narrowed, even to a caller that
            # forgot the narrowing function.
            if narrow_foreign is None:
                continue
            body = narrow_foreign(body)
        rows.append(body)
    return rows


def fetch_user_machines(
    db: Session, user_id: UUID, updated_after: str | None
) -> list[dict]:
    """Catch-up fetch of a user's machines (websocket-migration §2.6).

    Same `updated_at` watermark + safety window as `fetch_user_instances`.
    """
    query = db.query(Machine).filter(Machine.user_id == user_id)
    if updated_after is not None:
        floor = datetime.fromisoformat(updated_after) - WS_FETCH_SAFETY_WINDOW
        query = query.filter(Machine.updated_at >= floor)
    machines = query.order_by(Machine.updated_at.asc()).all()
    return [build_machine_update(machine)["body"] for machine in machines]


def _agent_models_hash(normalized: list[dict], modes: list[dict] | None = None) -> str:
    """Hash of the row's comparable content. ``modes`` folds in only when the
    row has some, so rows written before the column existed hash exactly as
    they always did until a report brings modes along."""
    payload: object = (
        normalized if not modes else {"models": normalized, "modes": modes}
    )
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _probe_marker(probe: object) -> dict | None:
    """The stored ``probe`` column value: where a listing came from."""
    if not isinstance(probe, dict) or not probe.get("source"):
        return None
    return {
        key: str(probe[key])[:64]
        for key in ("source", "fingerprint", "probed_at")
        if probe.get(key)
    }


def _same_probe(a: object, b: object) -> bool:
    """Same source and fingerprint. ``probed_at`` alone changing (a daemon
    restart re-reading an unchanged CLI) is not worth a write."""
    if not isinstance(a, dict) or not isinstance(b, dict):
        return a is None and b is None
    return (a.get("source"), a.get("fingerprint")) == (
        b.get("source"),
        b.get("fingerprint"),
    )


def upsert_machine_agent_models(
    db: Session,
    *,
    machine_id: UUID,
    agent_type: str,
    user_id: UUID,
    models: object,
    modes: object = None,
    probe: object = None,
) -> bool:
    """Cache an agent's available models (and modes) for a machine,
    write-on-change.

    Entries are stored in the ``protocol/agent_models.py`` shape. Who wins:

    * A report with a ``probe`` marker came from the daemon asking the CLI
      itself; it replaces the list.
    * Once a probe wrote the row, a session's report (no marker) only adds
      models and refreshes their fields: a session sees part of the list
      (Codex sessions list no hidden models) and must not shrink it.
    * Otherwise a report replaces the list, keeping any field it lacks from
      the entry with the same id, so an id-and-label report can't erase the
      efforts a richer source recorded.

    Skips empty model lists (never clobbers a known-good list with nothing)
    and skips writes when nothing changed (the common case — the lists are
    stable across sessions). ``modes`` is optional and merge-only: a report
    without modes keeps whatever the row already has, so a source that only
    knows models (an older wrapper) can't erase what a probe stored. Returns
    True iff a row was inserted/updated.
    """
    incoming = normalize_model_entries(models)
    if not incoming:
        return False
    row = db.get(MachineAgentModels, (machine_id, agent_type))
    existing = normalize_model_entries(row.models) if row is not None else []
    marker = _probe_marker(probe)
    if marker is not None:
        normalized = incoming
    elif row is not None and row.probe:
        normalized = merge_into(existing, incoming)
    else:
        normalized = carry_over_fields(incoming, existing)
    new_modes = normalize_model_entries(modes) or None
    if new_modes is None and row is not None and isinstance(row.modes, list):
        new_modes = normalize_model_entries(row.modes) or None
    new_probe = marker if marker is not None else (row.probe if row else None)
    new_hash = _agent_models_hash(normalized, new_modes)
    if (
        row is not None
        and row.models_hash == new_hash
        and _same_probe(row.probe, new_probe)
    ):
        return False
    if row is None:
        db.add(
            MachineAgentModels(
                machine_id=machine_id,
                agent_type=agent_type,
                user_id=user_id,
                models=normalized,
                modes=new_modes,
                models_hash=new_hash,
                probe=new_probe,
            )
        )
    else:
        row.models = normalized
        row.modes = new_modes
        row.models_hash = new_hash
        row.probe = new_probe
        row.user_id = user_id
    return True


def push_recent_directory_after_spawn(
    user_id: str, machine_id: str, directory: str
) -> None:
    """Push `directory` to the front of the machine's `recent_directories`.

    Opens its own session: callers are RPC / HTTP handlers that don't already
    have one, and decoupling this side-effect write from the request
    transaction means a failed update here can't roll back the spawn itself.
    Capped at 10 entries to bound `machine_metadata` size.
    """
    try:
        owner_uuid = UUID(user_id)
        machine_uuid = UUID(machine_id)
    except (ValueError, TypeError):
        return
    with SessionLocal() as db:
        machine = (
            db.query(Machine)
            .filter(Machine.id == machine_uuid, Machine.user_id == owner_uuid)
            .first()
        )
        if machine is None or home_name_in(directory, machine.home_dir) is not None:
            return
        metadata = (
            machine.machine_metadata
            if isinstance(machine.machine_metadata, dict)
            else {}
        ) or {}
        recent_dirs: list[str] = []
        if isinstance(metadata.get("recent_directories"), list):
            recent_dirs = [str(item) for item in metadata["recent_directories"]]
        recent_dirs = [directory] + [p for p in recent_dirs if p != directory]
        metadata["recent_directories"] = recent_dirs[:10]
        machine.machine_metadata = metadata
        attributes.flag_modified(machine, "machine_metadata")
        db.commit()


def get_or_create_agent_instance(
    db: Session,
    agent_instance_id: str,
    user_id: str,
    agent_type: str | None = None,
) -> AgentInstance:
    """Get an existing agent instance or create a new one.

    Args:
        db: Database session
        agent_instance_id: Agent instance ID (always required)
        user_id: User ID requesting access
        agent_type: Agent type name (required only when creating new instance)

    Returns:
        The agent instance (existing or newly created)

    Raises:
        ValueError: If instance not found, user doesn't have access, or agent_type missing when creating
    """
    # Try to get existing instance
    instance = get_agent_instance(db, agent_instance_id)

    if instance:
        # Validate access to existing instance
        if str(instance.user_id) != user_id:
            raise ValueError(
                "Access denied. Agent instance does not belong to authenticated user."
            )
        return instance
    else:
        # Create new instance with the provided ID
        if not agent_type:
            raise ValueError("agent_type is required when creating new instance")

        agent_type_obj = create_or_get_agent_type(db, agent_type, user_id)

        # Create instance with the specific ID
        instance = AgentInstance(
            id=UUID(agent_instance_id),
            agent_type_id=agent_type_obj.id,
            user_id=UUID(user_id),
            status=AgentStatus.ACTIVE,
        )
        db.add(instance)
        db.flush()  # Flush to ensure the instance is in the session with its ID
        return instance


def update_session_title_if_needed(
    db: Session,
    instance_id: UUID,
    user_message: str,
) -> None:
    """
    Update the session title if it's NULL by generating a title from the user message.

    This function:
    - Checks if the instance name is NULL
    - If NULL, generates a title using the LLM
    - Updates the instance name in the database
    - Handles errors gracefully

    Args:
        db: Database session
        instance_id: Agent instance ID
        user_message: The user's message content
    """
    try:
        # Get the instance and check if name is already set
        instance = (
            db.query(AgentInstance).filter(AgentInstance.id == instance_id).first()
        )
        if not instance:
            logger.warning(f"Instance {instance_id} not found for title generation")
            return

        if instance.name is not None:
            logger.debug(
                f"Instance {instance_id} already has a name, skipping title generation"
            )
            return

        # Generate the title using the LLM utility
        written_by = parse_session_message(user_message)
        title = generate_conversation_title(
            written_by.body if written_by else user_message
        )

        if title:
            instance.name = title
            db.commit()
            logger.info(f"Updated instance {instance_id} with title: {title}")
        else:
            logger.debug(f"No title generated for instance {instance_id}")

    except Exception as e:
        logger.error(
            f"Failed to update session title for instance {instance_id}: {str(e)}"
        )
        try:
            db.rollback()
        except Exception:
            pass


def end_session(db: Session, agent_instance_id: str, user_id: str) -> tuple[str, str]:
    """End an agent session by marking it as completed.

    Args:
        db: Database session
        agent_instance_id: Agent instance ID to end
        user_id: Authenticated user ID

    Returns:
        Tuple of (agent_instance_id, final_status)
    """
    instance = get_or_create_agent_instance(db, agent_instance_id, user_id)
    lock_for_metadata(db, instance)
    if instance.status not in (AgentStatus.COMPLETED, AgentStatus.DELETED):
        note_runner_exited(instance)

    # Don't overwrite DELETED status
    if instance.status != AgentStatus.DELETED:
        instance.status = AgentStatus.COMPLETED
        instance.ended_at = datetime.now(timezone.utc)
        instance.last_heartbeat_at = datetime.now(timezone.utc)

    return str(instance.id), instance.status.value


def create_agent_message(
    db: Session,
    instance_id: UUID,
    content: str,
    requires_user_input: bool = False,
    message_metadata: dict | None = None,
    message_id: UUID | None = None,
) -> Message:
    """Create a new agent message without committing"""
    instance = db.query(AgentInstance).filter(AgentInstance.id == instance_id).first()
    if instance and instance.status not in (AgentStatus.COMPLETED, AgentStatus.DELETED):
        if requires_user_input:
            instance.status = AgentStatus.AWAITING_INPUT
        else:
            instance.status = AgentStatus.ACTIVE
        # Stamp heartbeat for any agent activity
        instance.last_heartbeat_at = datetime.now(timezone.utc)

    message = Message(
        id=message_id or uuid4(),
        agent_instance_id=instance_id,
        sender_type=SenderType.AGENT,
        content=content,
        requires_user_input=requires_user_input,
        message_metadata=message_metadata,
    )
    db.add(message)
    db.flush()  # Flush to get the message ID

    # Update last read message
    if instance:
        instance.last_read_message_id = message.id
        if requires_user_input:
            lock_for_metadata(db, instance)
            note_open_prompt(instance, message.id)

    return message


async def wait_for_answer(
    db: Session,
    question_id: UUID,
    timeout_seconds: int = 86400,  # 24 hours default
    tool_context: Context | None = None,
) -> str | None:
    """Wait for an answer to a question using polling.

    Read-only, and every poll ends its transaction before the wait. The wait
    can last as long as the person takes to answer (up to a day), and an open
    transaction holds its locks on `agent_instances` and `messages` for all of
    it: a migration's `ALTER TABLE` then queues behind it, and every other
    query on those tables queues behind the `ALTER`. Ending the transaction
    also hands the connection back to the pool between polls.
    """
    start_time = time.time()
    last_progress_report = start_time
    total_minutes = timeout_seconds // 60

    # Get the question message
    try:
        question = db.query(Message).filter(Message.id == question_id).first()
        if not question or not question.requires_user_input:
            return None
        instance_id = question.agent_instance_id
        asked_at = question.created_at
    finally:
        db.rollback()

    while time.time() - start_time < timeout_seconds:
        try:
            # Check if agent has moved on (last read message changed)
            last_read = (
                db.query(AgentInstance.last_read_message_id)
                .filter(AgentInstance.id == instance_id)
                .first()
            )

            # If last_read_message_id has changed from our question, agent has moved on
            if last_read is not None and last_read[0] != question_id:
                return None

            # Check for a user message after this question
            answer = (
                db.query(Message.content)
                .filter(
                    Message.agent_instance_id == instance_id,
                    Message.sender_type == SenderType.USER,
                    Message.created_at > asked_at,
                    or_(
                        not_written_by_a_session(),
                        Message.message_metadata[ANSWERS].astext == str(question_id),
                    ),
                )
                .order_by(Message.created_at)
                .first()
            )
        finally:
            db.rollback()

        if answer is not None:
            if tool_context:
                await tool_context.report_progress(total_minutes, total_minutes)

            return answer[0]

        # Report progress every minute if tool_context is provided
        current_time = time.time()
        if tool_context and (current_time - last_progress_report) >= 60:
            elapsed_minutes = int((current_time - start_time) / 60)
            await tool_context.report_progress(elapsed_minutes, total_minutes)
            last_progress_report = current_time

        await asyncio.sleep(1)

    return None


def get_attachment_for_agent(
    db: Session, attachment_id: UUID, user_id: UUID
) -> MessageAttachment | None:
    """Fetch an attachment an agent process may read, scoped to its user.

    Allowed when the agent's user uploaded it, or when it belongs to an
    instance that user owns (shared-access senders upload into the owner's
    instance, and the owner's agent must be able to read those).
    """
    attachment = (
        db.query(MessageAttachment)
        .filter(MessageAttachment.id == attachment_id)
        .first()
    )
    if not attachment:
        return None
    if attachment.user_id == user_id:
        return attachment
    instance = (
        db.query(AgentInstance)
        .filter(AgentInstance.id == attachment.agent_instance_id)
        .first()
    )
    if instance and instance.user_id == user_id:
        return attachment
    return None


def get_queued_user_messages(
    db: Session, instance_id: UUID, last_read_message_id: UUID | None = None
) -> list[Message] | None:
    """Get all user messages since the agent last read them.

    Args:
        db: Database session
        instance_id: Agent instance ID
        last_read_message_id: The message ID the agent last read (optional)

    Returns:
        - None if last_read_message_id doesn't match the instance's current last_read_message_id
        - Empty list if no new messages
        - List of messages if there are new user messages
    """
    # Get the agent instance to check last read message
    instance = db.query(AgentInstance).filter(AgentInstance.id == instance_id).first()
    if not instance:
        return []

    if (
        last_read_message_id is not None
        and instance.last_read_message_id != last_read_message_id
    ):
        return None

    # If no last read message, get all user messages
    if not instance.last_read_message_id:
        messages = (
            db.query(Message)
            .filter(
                Message.agent_instance_id == instance_id,
                Message.sender_type == SenderType.USER,
            )
            .order_by(Message.created_at)
            .all()
        )
    else:
        last_read_message = (
            db.query(Message)
            .filter(Message.id == instance.last_read_message_id)
            .first()
        )

        if not last_read_message:
            return []

        # Get all user messages after the last read message
        messages = (
            db.query(Message)
            .filter(
                Message.agent_instance_id == instance_id,
                Message.sender_type == SenderType.USER,
                Message.created_at > last_read_message.created_at,
            )
            .order_by(Message.created_at)
            .all()
        )

    # Update last_read_message_id if we have messages
    # This ensures subsequent polls don't return the same messages
    if messages:
        instance.last_read_message_id = messages[-1].id

    return messages


def mark_message_consumed(
    db: Session, message_id: UUID, *, steered: bool = False
) -> Message | None:
    """Stamp `message_metadata["queue"]` as consumed, unless already cancelled.

    `steered=True` records that the wrapper delivered the message into the
    agent's *running* turn (the user's Steer request) rather than as the
    next turn — the UI badges the message accordingly.

    Server-side `jsonb_set` so concurrent writers never clobber each other's
    metadata keys outside `queue`. Skips the update (via the WHERE clause)
    when `queue.status` is already `"cancelled"` — a race between the user
    cancelling a queued message and the agent picking it up must leave the
    cancellation as the terminal state.

    `message_metadata` defaults to Python `None`, and this JSONB column does
    not set `none_as_null=True`, so "no metadata yet" is stored as the JSON
    scalar `null`, not SQL NULL — `coalesce()` alone does not catch that.
    `jsonb_typeof(...) == "object"` is the guard that works for both SQL NULL
    and JSON null (and any other non-object shape), falling back to `{}`
    before `jsonb_set` writes the `queue` key.

    Returns the refreshed row, or None if no message has this id.
    """
    now = datetime.now(timezone.utc).isoformat()
    stmt = (
        update(Message)
        .where(
            Message.id == message_id,
            Message.message_metadata[("queue", "status")].astext.is_distinct_from(
                "cancelled"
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
                cast(
                    {"status": "consumed", "consumed_at": now}
                    | ({"steered": True} if steered else {}),
                    JSONB,
                ),
            )
        )
    )
    db.execute(stmt)
    db.flush()
    return db.query(Message).filter(Message.id == message_id).first()


def requeue_user_message(db: Session, message_id: UUID) -> Message | None:
    """Put a `queue.status=steer` message back to `queued`.

    The wrapper calls this when it could not deliver a Steer request into
    the running turn (Codex `activeTurnNotSteerable`, an older agent CLI, a
    dead transport): the message stays in the wrapper's local queue and runs
    as the next turn, so the UI should show it as plainly queued again. The
    strict `== "steer"` guard means a message that was consumed or cancelled
    in the meantime is left alone (returns the row unchanged).

    Same `jsonb_typeof` guard as `mark_message_consumed`. Returns the
    refreshed row, or None if no message has this id.
    """
    now = datetime.now(timezone.utc).isoformat()
    stmt = (
        update(Message)
        .where(
            Message.id == message_id,
            Message.message_metadata[("queue", "status")].astext == "steer",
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
                cast({"status": "queued", "requeued_at": now}, JSONB),
            )
        )
    )
    db.execute(stmt)
    db.flush()
    return db.query(Message).filter(Message.id == message_id).first()


def is_agent_message_stored(
    db: Session, message_id: UUID, agent_instance_id: str, user_id: str
) -> bool:
    instance = get_agent_instance(db, agent_instance_id)
    if instance is None or str(instance.user_id) != user_id:
        return False
    return (
        db.query(Message.id)
        .filter(
            Message.id == message_id,
            Message.agent_instance_id == instance.id,
            Message.sender_type == SenderType.AGENT,
        )
        .first()
        is not None
    )


def send_agent_message(
    db: Session,
    agent_instance_id: str,
    content: str,
    user_id: str,
    agent_type: str | None = None,
    requires_user_input: bool = False,
    git_diff: str | None = None,
    message_metadata: dict | None = None,
    message_id: UUID | None = None,
) -> tuple[str, str, list[Message]]:
    """High-level function to send an agent message and get queued user messages.

    Blocking (sync SQLAlchemy). Async callers must run it in a worker thread —
    it used to be declared `async def` with no `await` inside, which made
    every caller run this write on the event loop.

    This combines the common pattern of:
    1. Getting or creating an agent instance
    2. Validating access (if existing instance)
    3. Creating a message
    4. Updating git diff if provided
    5. Getting any queued user messages

    Args:
        db: Database session
        agent_instance_id: Agent instance ID (pass None to create new)
        content: Message content
        user_id: Authenticated user ID
        agent_type: Type of agent (required if creating new instance)
        requires_user_input: Whether this is a question requiring response
        git_diff: Optional git diff to update on the instance
        message_metadata: Optional metadata for the message
        message_id: Optional id to store the message under

    Returns:
        Tuple of (agent_instance_id, message_id, list of queued user message contents)
    """
    # Get or create instance using the unified function
    instance = get_or_create_agent_instance(db, agent_instance_id, user_id, agent_type)

    # Update git diff if provided (but don't commit yet)
    if git_diff is not None:
        sanitized_diff = sanitize_git_diff(git_diff)
        if sanitized_diff is not None:  # Allow empty string (cleared diff)
            instance.git_diff = sanitized_diff
        else:
            logger.warning(
                f"Invalid git diff format for instance {instance.id}, skipping git diff update"
            )

    queued_messages = get_queued_user_messages(
        db, instance.id, instance.last_read_message_id
    )

    # Create the message (this will update last_read_message_id)
    message = create_agent_message(
        db=db,
        instance_id=instance.id,
        content=content,
        requires_user_input=requires_user_input,
        message_metadata=message_metadata,
        message_id=message_id,
    )

    # Handle the None case (shouldn't happen here since we just created the message)
    if queued_messages is None:
        queued_messages = []

    return str(instance.id), str(message.id), queued_messages


def create_user_message(
    db: Session,
    agent_instance_id: str,
    content: str,
    user_id: str,
    mark_as_read: bool = True,
) -> dict:
    """Create a user message for an agent instance.

    Args:
        db: Database session
        agent_instance_id: Agent instance ID to send the message to
        content: Message content
        user_id: Authenticated user ID
        mark_as_read: Whether to update last_read_message_id (default: True)

    Returns:
        Dictionary with message details:
        - id: Message ID
        - content: Message content
        - sender_type: "user"
        - created_at: Creation timestamp
        - requires_user_input: False
        - marked_as_read: Whether the message was marked as read
        - instance_id: The agent instance ID

    Raises:
        ValueError: If instance not found or user doesn't have access
    """
    instance = get_agent_instance(db, agent_instance_id)
    if not instance:
        raise ValueError("Agent instance not found")

    if str(instance.user_id) != user_id:
        raise ValueError("Agent instance not found")

    # Create the user message
    message = Message(
        agent_instance_id=UUID(agent_instance_id),
        sender_type=SenderType.USER,
        sender_user_id=instance.user_id,
        content=content,
        requires_user_input=False,
        message_metadata=_written_by(db, content, user_id, instance),
    )
    db.add(message)
    db.flush()  # Get the message ID
    db.refresh(message)  # Get database-computed values like created_at

    # Only reactivate if not in terminal state (DELETED)
    # It is ok to reactivate COMPLETED instances
    if instance.status != AgentStatus.DELETED:
        instance.status = AgentStatus.ACTIVE
    withdraw_archive_after_turn(instance)

    # Update last_read_message_id if requested
    if mark_as_read:
        instance.last_read_message_id = message.id

    return {
        "id": str(message.id),
        "content": message.content,
        "sender_type": message.sender_type.value,
        "created_at": message.created_at,
        "requires_user_input": message.requires_user_input,
        "marked_as_read": mark_as_read,
        "instance_id": agent_instance_id,
    }


def _written_by(
    db: Session, content: str, user_id: str, instance: AgentInstance
) -> dict[str, object] | None:
    """A session's launch prompt is posted here by its own runner. One another
    session wrote says so in its header."""
    header = parse_session_message(content)
    if header is None:
        return None
    sender = (
        db.query(AgentInstance)
        .filter(
            AgentInstance.id == UUID(header.session_id),
            AgentInstance.user_id == UUID(user_id),
        )
        .first()
    )
    if sender is None:
        return None
    return sender_metadata(sender, instance)


def resolve_spawn_agent_profile(
    user_id: UUID | str,
    agent_profile_id: UUID | str,
    *,
    machine_id: UUID | str | None,
    session_id: UUID | None = None,
    scheduled: bool = False,
) -> dict | None:
    """Load an agent profile for a spawn, scoped to who may run it.

    Returns ``{"id", "agent", "system_prompt"}`` or ``None`` when the id is
    unknown, malformed, archived, or not usable by this user — neither their
    own personal profile nor an agent of a team they are an active member of
    (``usable_profile_filter``). The scope is the point: a ``system_prompt`` is
    text injected into the agent process, so resolving it server-side from an
    id — rather than trusting instructions sent in the spawn metadata — is what
    keeps anyone else's profile out of this user's session.

    ``system_prompt`` is everything the agent is told (``agent_instructions``) on
    the computer ``machine_id``; ``session_id`` names the session when it is one
    being resumed, and ``scheduled`` marks an automation's run.
    """
    try:
        owner_uuid = UUID(str(user_id))
        profile_uuid = UUID(str(agent_profile_id))
        machine_uuid = UUID(str(machine_id)) if machine_id is not None else None
    except ValueError:
        return None
    with SessionLocal() as db:
        profile = (
            db.query(AgentProfile)
            .filter(
                AgentProfile.id == profile_uuid,
                usable_profile_filter(owner_uuid),
                AgentProfile.is_archived.is_(False),
            )
            .first()
        )
        if profile is None:
            return None
        return {
            "id": str(profile.id),
            "agent": profile.agent,
            "system_prompt": agent_instructions(
                db,
                owner_uuid,
                profile,
                machine_id=machine_uuid,
                session_id=session_id,
                scheduled=scheduled,
            ),
        }


def stamp_instance_agent_profile(
    user_id: str, instance_id: str, agent_profile_id: str
) -> bool:
    """Record which profile a session was started from (display-only provenance).

    Separate from the spawn RPC because the daemon mints the instance id locally
    and the row only appears when the wrapper registers, moments later — so the
    caller polls with this rather than writing inside the spawn transaction.
    Returns False while the row is still missing, so the caller can retry.
    """
    try:
        owner_uuid = UUID(user_id)
        instance_uuid = UUID(instance_id)
        profile_uuid = UUID(agent_profile_id)
    except (ValueError, TypeError):
        return True  # unusable input: nothing to wait for
    with SessionLocal() as db:
        instance = (
            db.query(AgentInstance)
            .filter(
                AgentInstance.id == instance_uuid,
                AgentInstance.user_id == owner_uuid,
            )
            .first()
        )
        if instance is None:
            return False
        instance.agent_profile_id = profile_uuid
        db.commit()
        return True
