"""The automation sweep loop.

A plain asyncio timer (Postgres has no wall-clock trigger and "run at 9am" is a
future time, not a row change). Every SWEEP_INTERVAL it claims due rows, advances
each row's `next_run_at` inside the claim transaction (v1's dedup guarantee), then
dispatches outside the lock and records a history row.

The claim has already moved `next_run_at` on by the time a run dispatches, so a
run that raises must still leave a history row (``failed``, with a short reason)
and a log line: otherwise the slot is gone with no trace of it.
"""

import asyncio
import logging
from datetime import datetime, timezone
from uuid import UUID

from shared.agent_profile_resolution import resolve_automation_config
from shared.config import settings
from shared.database import Automation, AgentInstance, AutomationRun
from shared.database.agent_chats import paused_agent_of_automation
from shared.database.session import SessionLocal
from shared.scheduling import compute_next_run
from servers.profile_provenance import stamp_agent_profile_in_background

from .dispatch import DispatchResult, dispatch_automation
from .session_dispatch import dispatch_to_session

logger = logging.getLogger(__name__)

SWEEP_INTERVAL = 30.0  # seconds; ±interval granularity is fine for daily/weekly
CLAIM_LIMIT = 50
# How long to wait for the spawned agent to self-register before recording the
# run, so `agent_instance_id` links to a real row. The spawn RPC returns as soon
# as the daemon Popen's the process, before the agent registers.
INSTANCE_LINK_WAIT = 8.0
INSTANCE_LINK_POLL = 0.5
# The run history shows `detail` as a hint; the full traceback goes to the log.
ERROR_DETAIL_MAX = 200


def _error_detail(exc: BaseException) -> str:
    """A one-line reason for a run that raised, short enough for the run history."""
    lines = str(exc).strip().splitlines()
    text = lines[0] if lines else type(exc).__name__
    return f"error: {text}"[:ERROR_DETAIL_MAX]


def _claim_due_blocking() -> list[dict]:
    """Claim due rows and advance their next fire time in one short transaction.

    Uses `FOR UPDATE SKIP LOCKED` so this is safe even if two sweeps overlap, and
    advances `next_run_at` before commit so a row can't be double-claimed. Returns
    plain dicts (ORM rows expire after commit)."""
    now = datetime.now(timezone.utc)
    claimed: list[dict] = []
    with SessionLocal() as db:
        rows = (
            db.query(Automation)
            .filter(
                Automation.enabled.is_(True),
                Automation.next_run_at.isnot(None),
                Automation.next_run_at <= now,
            )
            .order_by(Automation.next_run_at.asc())
            .with_for_update(skip_locked=True)
            .limit(CLAIM_LIMIT)
            .all()
        )
        for row in rows:
            # A referenced profile is resolved HERE — at claim time, moments
            # before the spawn — which is what makes "edit the agent, the next
            # run picks it up" true. The row's own session_config doubles as the
            # fallback snapshot; refresh it whenever the live profile answered,
            # so an automation stays runnable if the profile is later archived.
            resolved = resolve_automation_config(
                db,
                agent_profile_id=row.agent_profile_id,
                session_config=row.session_config,
                owner_id=row.user_id,
                machine_id=row.machine_id,
                scheduled=True,
            )
            if resolved.from_profile and resolved.session_config != row.session_config:
                row.session_config = resolved.session_config
            claimed.append(
                {
                    "id": row.id,
                    "user_id": row.user_id,
                    "machine_id": row.machine_id,
                    "directory": row.directory,
                    "worktree": dict(row.worktree) if row.worktree else None,
                    "session_config": resolved.session_config,
                    "system_prompt": resolved.system_prompt,
                    # Only when the live profile answered: a run that fell back
                    # to the snapshot is not that agent's run.
                    "agent_profile_id": (
                        row.agent_profile_id if resolved.from_profile else None
                    ),
                    "agent_instance_id": row.agent_instance_id,
                    "paused_agent": paused_agent_of_automation(db, row),
                    "prompt": row.prompt,
                    "planned_at": row.next_run_at,
                }
            )
            if row.schedule_kind == "recurring":
                row.next_run_at = compute_next_run(
                    row.frequency,
                    tz_name=row.timezone,
                    after=now,
                    anchor=row.anchor_at,
                )
                # A frequency that no longer yields a future time disables the row
                # rather than spinning.
                if row.next_run_at is None:
                    row.enabled = False
            else:  # one-time — fire once, then disable
                row.enabled = False
                row.next_run_at = None
        db.commit()
    return claimed


def _instance_exists_blocking(instance_id: UUID) -> bool:
    with SessionLocal() as db:
        return (
            db.query(AgentInstance.id).filter(AgentInstance.id == instance_id).first()
            is not None
        )


def _record_run_blocking(
    row: dict, result: DispatchResult, linked_instance_id: UUID | None
) -> None:
    now = datetime.now(timezone.utc)
    with SessionLocal() as db:
        run = AutomationRun(
            automation_id=row["id"],
            user_id=row["user_id"],
            agent_instance_id=linked_instance_id,
            planned_at=row["planned_at"],
            fired_at=now,
            status=result.status,
            detail=result.detail,
        )
        db.add(run)
        changes: dict = {"last_run_at": now, "last_run_status": result.status}
        if result.disable:
            changes["enabled"] = False
        db.query(Automation).filter(Automation.id == row["id"]).update(changes)
        db.commit()


class AutomationScheduler:
    def __init__(self) -> None:
        self._task: asyncio.Task | None = None
        self._closed = False

    async def start(self) -> None:
        # rpc_router (the daemon registry) is process-local to the WebSocket-
        # enabled `server` app; a sweep anywhere else can never reach a daemon.
        if not settings.enable_websocket:
            logger.info("automation scheduler disabled (enable_websocket=false)")
            return
        if self._task is not None:
            return
        self._closed = False
        self._task = asyncio.create_task(self._run())
        logger.info("automation scheduler started (sweep=%.0fs)", SWEEP_INTERVAL)

    async def stop(self) -> None:
        self._closed = True
        if self._task is None:
            return
        self._task.cancel()
        try:
            await self._task
        except asyncio.CancelledError:
            pass
        except Exception:  # never let shutdown raise
            logger.exception("automation scheduler shutdown error")
        self._task = None

    async def _run(self) -> None:
        while not self._closed:
            try:
                claimed = await asyncio.to_thread(_claim_due_blocking)
                if claimed:
                    logger.info("automation sweep: dispatching %d run(s)", len(claimed))
                    await asyncio.gather(
                        *(self._process_row(row) for row in claimed),
                        return_exceptions=True,
                    )
            except asyncio.CancelledError:
                raise
            except Exception:  # one bad sweep must not kill the loop
                logger.exception("automation scheduler sweep failed")
            try:
                await asyncio.sleep(SWEEP_INTERVAL)
            except asyncio.CancelledError:
                raise

    async def _process_row(self, row: dict) -> None:
        """Dispatch one claimed run and record it in the run history.

        The sweep gathers these with ``return_exceptions=True``, so nothing may
        escape unlogged: a dispatch that raises is recorded as ``failed``, and a
        record that raises is at least logged."""
        try:
            if row.get("paused_agent") is not None:
                result, linked = (
                    DispatchResult(
                        status="skipped", detail=f"{row['paused_agent']} is paused"
                    ),
                    None,
                )
            elif row.get("agent_instance_id") is not None:
                result, linked = await self._dispatch_session_row(row)
            else:
                result, linked = await self._dispatch_row(row)
        except Exception as exc:  # record it in the history, don't lose it
            logger.exception("automation %s: run failed", row["id"])
            result, linked = (
                DispatchResult(status="failed", detail=_error_detail(exc)),
                None,
            )
        try:
            await asyncio.to_thread(_record_run_blocking, row, result, linked)
        except Exception:  # the run is gone from history; keep it in the log
            logger.exception(
                "automation %s: could not record its %s run", row["id"], result.status
            )

    async def _dispatch_row(self, row: dict) -> tuple[DispatchResult, UUID | None]:
        if row["machine_id"] is None:
            return DispatchResult(
                status="failed", detail="machine removed", disable=True
            ), None
        result = await dispatch_automation(
            user_id=row["user_id"],
            machine_id=row["machine_id"],
            directory=row["directory"],
            worktree=row["worktree"],
            session_config=row["session_config"],
            prompt=row["prompt"],
            system_prompt=row.get("system_prompt"),
            unattended=True,
        )
        linked = None
        if result.status == "fired" and result.agent_instance_id:
            # Stamp the session with the agent it ran as, the same as a spawn
            # from the new-session picker does. Without it the session reads as
            # a plain one: no agent on the session page, no Run history entry,
            # and its task comments signed by the user instead of the agent.
            if row.get("agent_profile_id"):
                stamp_agent_profile_in_background(
                    str(row["user_id"]),
                    result.agent_instance_id,
                    str(row["agent_profile_id"]),
                )
            linked = await self._await_instance(result.agent_instance_id)
        return result, linked

    async def _dispatch_session_row(
        self, row: dict
    ) -> tuple[DispatchResult, UUID | None]:
        """A run of an automation that continues one session. The session
        already exists, so the run links to it straight away."""
        result = await dispatch_to_session(
            user_id=row["user_id"],
            automation_id=row["id"],
            instance_id=row["agent_instance_id"],
            prompt=row["prompt"],
        )
        linked = row["agent_instance_id"] if result.agent_instance_id else None
        return result, linked

    async def _await_instance(self, instance_id: str) -> UUID | None:
        """Wait (bounded) for the spawned agent to self-register so the run row
        can link to it. Returns the id if the row appears, else None.

        The run has already fired by now, so a failed lookup only loses the
        link: it must not turn the run into a failed one."""
        try:
            inst = UUID(instance_id)
        except (ValueError, TypeError):
            return None
        waited = 0.0
        while waited < INSTANCE_LINK_WAIT:
            try:
                exists = await asyncio.to_thread(_instance_exists_blocking, inst)
            except Exception:  # the run fired; only its link is lost
                logger.exception("automation run: could not look up session %s", inst)
                return None
            if exists:
                return inst
            await asyncio.sleep(INSTANCE_LINK_POLL)
            waited += INSTANCE_LINK_POLL
        return None
