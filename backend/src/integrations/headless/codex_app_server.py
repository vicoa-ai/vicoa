"""Native ``codex app-server`` session.

Drives a single Codex conversation for one ``agent_instance`` over the
JSON-RPC NDJSON transport. Scope of this slice (tracer bullet):

- bring-up: ``initialize`` -> ``initialized`` -> ``thread/start``
- one turn: ``turn/start`` -> ``item/completed(agentMessage)`` -> ``turn/completed``
- write one vicoa ``messages`` row per non-intercepted item
- ``/compact``, ``/review`` and ``/goal`` (``codex/commands.py``)

Out of scope here (subsequent slices, all numbered in
``plans/todos/native-codex-app-server.md``): permission flow, plan mode,
thread resume, cancel/interrupt, more item variants,
token-usage snapshots, ``skills/changed`` invalidation, subprocess spawn,
crash-loop detector.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from typing import Any, Dict, List, Optional

from integrations.headless import auq
from integrations.headless import usage as usage_mod
from integrations.headless.usage import UsageState
from integrations.headless.codex.commands import (
    GOAL_ACTIVE,
    NO_GOAL,
    describe_goal,
    goal_end_notice,
    review_target,
)
from integrations.headless.codex.errors import (
    RETRY_NOTICE,
    custom_model_server,
    model_server_note,
)
from integrations.headless.codex.item_renderer import render_item
from integrations.headless.codex.message_id import message_id_for
from integrations.headless.codex.permission import (
    DECISION_CANCEL,
    parse_decision,
    render_command_permission_prompt,
    render_file_change_permission_prompt,
)
from integrations.headless.codex.subagents import CodexSubAgents
from integrations.headless.model_discovery import codex_entries
from integrations.headless.codex.transport import (
    CodexRequestError,
    CodexTransport,
    CodexTransportClosed,
)
from integrations.headless.permission import PermissionReplyRegistry
from integrations.headless.thinking import build_thinking_metadata
from integrations.headless.session_lifecycle import (
    WRAPPER_STOP_STATUSES as _WRAPPER_STOP_STATUSES,
)
from vicoa.attachments import (
    AttachmentRef,
    attachment_note,
    attachments_dir,
    is_image_mime,
    save_attachment,
    unavailable_note,
)


# 24 hours — matches the claude_code AUQ timeout
# (claude_code.py:80::ASK_USER_QUESTION_TIMEOUT_SECONDS). Long enough that a
# user can step away and come back; short enough that genuinely abandoned
# sessions don't leak futures forever.
_AUQ_TIMEOUT_SECONDS = 24 * 60 * 60

# Per-call request bounds forwarded to ``transport.send_request``. Codex work
# is legitimately long, so these bound the *handshake*, not the agent's
# thinking: ``turn/start`` only returns once codex accepts the turn (the turn
# itself streams afterwards); ``model/list`` and ``turn/interrupt`` are quick
# control RPCs. A stall in any of them used to hang the caller forever.
_TURN_START_TIMEOUT = 90.0
_MODEL_LIST_TIMEOUT = 10.0
_CONFIG_READ_TIMEOUT = 10.0
_INTERRUPT_TIMEOUT = 10.0
_STEER_TIMEOUT = 10.0
_GOAL_TIMEOUT = 10.0
_SETTINGS_TIMEOUT = 10.0

# Silence watchdog (``_run_status_watchdog``): if codex sends *nothing at all*
# for this long while a turn is open — no deltas, no completion — settle the
# status row to AWAITING_INPUT and unwedge the parked turn. Ported from
# claude_code's watchdog (``_STATUS_SETTLE_IDLE_SECONDS`` / interval); the
# transport reader never stops, so any later output re-activates the session.
_STATUS_SETTLE_IDLE_SECONDS = 600.0
_STATUS_WATCHDOG_INTERVAL = 30.0

# How long ``interrupt`` waits for an in-flight ``turn/start`` to identify its
# turn before deciding what to interrupt. A Stop pressed in the gap between
# turn/start-sent and its response used to just settle status and miss the turn
# actually starting. Short so Stop still feels responsive.
_INTERRUPT_IDENTIFY_TIMEOUT = 5.0
_END_COMMAND_TIMEOUT = 5.0


logger = logging.getLogger(__name__)

_CLIENT_INFO = {"name": "vicoa", "title": "Vicoa", "version": "0.1"}


# Canonical vicoa-server agent_instance status strings (mirrors the values
# used by ``acp_base.py:_set_agent_status`` and the dashboard's status chips).
_STATUS_ACTIVE = "ACTIVE"
_STATUS_AWAITING_INPUT = "AWAITING_INPUT"


# Vicoa permission_mode -> codex per-turn overrides. The shape of these
# overrides is verified against codex 0.144.5's app-server schema (dumped via
# `codex app-server generate-json-schema`): approvalPolicy=AskForApproval,
# sandboxPolicy discriminated on `type`, collaborationMode={mode, settings}.
# Earlier 0.131.0/0.135.0 notes predate that schema-dump check.
#
# | vicoa permission_mode | approvalPolicy | sandboxPolicy.type   | collabMode |
# |-----------------------|----------------|----------------------|------------|
# | default               | (inherit)      | (inherit)            | default    |
# | bypassPermissions     | never          | dangerFullAccess     | default    |
PERMISSION_MODE_DEFAULT = "default"
PERMISSION_MODE_BYPASS = "bypassPermissions"


def _codex_question_to_vicoa(question: Dict[str, Any]) -> Dict[str, Any]:
    """Translate one Codex ``RequestUserInputQuestion`` to the shape vicoa-app
    / vicoa-web's picker parses (``auq.build_metadata`` normalises further).

    Key remapping:
    * ``header`` / ``question`` / ``options`` -> same names
    * ``isOther`` / ``isSecret`` -> dropped (vicoa picker has no equivalent).
      v1: when ``isOther`` is true and the user wants free text, they'd need
      a text-mode question. Codex doesn't currently emit text-mode questions
      via this RPC (it always has options); revisit if that changes.
    * No codex multi-select flag — defaults to single-select.
    """
    return {
        "question": question.get("question") or "",
        "header": question.get("header"),
        "options": question.get("options") or [],
        "multi_select": False,
    }


def _build_codex_answers(
    questions: List[Dict[str, Any]], decoded: Dict[str, Any]
) -> Dict[str, Dict[str, List[str]]]:
    """Map the dashboard's per-question reply onto Codex's
    ``{question.id: {answers: [labels]}}`` response shape.

    Iterates ``questions`` and ``decoded["answers"]`` in lockstep (the
    dashboard returns answers in question order). For each:
    * ``mode == "option"``: look up the selected option's label by index
      (single-select) or join indices (multi-select fallback).
    * ``mode == "text"``: pass the typed string straight through.

    Missing / empty answers are omitted; codex treats an absent question id
    the same as ``{answers: []}``.
    """
    answer_blocks = decoded.get("answers") or []
    out: Dict[str, Dict[str, List[str]]] = {}
    for i, question in enumerate(questions):
        qid = question.get("id")
        if not isinstance(qid, str) or not qid:
            continue
        if i >= len(answer_blocks):
            continue
        answer = answer_blocks[i]
        if not isinstance(answer, dict):
            continue
        labels: List[str] = []
        mode = answer.get("mode")
        if mode == "text":
            text = answer.get("text")
            if isinstance(text, str) and text.strip():
                labels.append(text.strip())
        elif mode == "option":
            options = question.get("options") or []
            indexes: List[int] = []
            if "option_indexes" in answer:
                raw_indexes = answer.get("option_indexes") or []
                indexes = [idx for idx in raw_indexes if isinstance(idx, int)]
            elif "option_index" in answer:
                idx = answer.get("option_index")
                if isinstance(idx, int):
                    indexes = [idx]
            for idx in indexes:
                if 0 <= idx < len(options) and isinstance(options[idx], dict):
                    label = options[idx].get("label")
                    if isinstance(label, str) and label:
                        labels.append(label)
        if labels:
            out[qid] = {"answers": labels}
    return out


class CodexAppServerSession:
    # Set by the runner when a prewarmed session's first prompt is still being
    # POSTed for display: agent messages wait for it, so no reply is filed
    # above the prompt in chat. See ``hold_agent_posts_until``.
    _agent_post_gate: Optional["asyncio.Task[Any]"] = None

    def __init__(
        self,
        *,
        vicoa_client: Any,
        instance_id: str,
        cwd: str,
        transport: CodexTransport,
        thread_id: Optional[str] = None,
        agent_type: str = "codex",
        model: Optional[str] = None,
        effort: Optional[str] = None,
        permission_mode: Optional[str] = None,
        system_prompt: Optional[str] = None,
    ) -> None:
        self.vicoa_client = vicoa_client
        self.instance_id = instance_id
        self.cwd = cwd
        self.transport = transport
        self.thread_id = thread_id
        self.agent_type = agent_type
        # Per-turn overrides forwarded to ``turn/start``. Codex's default
        # model (``gpt-5-codex``) is NOT supported on ChatGPT auth, so
        # callers SHOULD pass an explicit model when the user is on
        # chatgpt — otherwise the first turn fails with HTTP 400.
        self.model = model
        self.effort = effort
        # Custom instructions. codex is the THREAD_PARAM transport
        # (protocol/system_prompt.py): the thread is opened with them, so they
        # are a real system-level instruction, not prompt text.
        self.system_prompt = system_prompt
        # vicoa-side permission_mode ("default" / "bypassPermissions").
        # `default` inherits the user's codex config; `bypassPermissions`
        # overrides approvalPolicy + sandboxPolicy. See PERMISSION_MODE_*
        # constants for the canonical mapping.
        self.permission_mode = permission_mode

        # Live model discovery (codex ``model/list``). Populated by
        # :py:meth:`discover_and_report_models` after bring-up; stays empty when
        # the installed codex predates ``model/list`` or the call fails, in
        # which case the static agent-catalog list is the picker fallback.
        self.available_models: List[Dict[str, Any]] = []
        self.discovered_default_model: Optional[str] = None

        self.status = "starting"
        # Set by the runner when the session is closed from another client, so
        # a racing in-flight turn can't re-open the row via _set_status.
        self.stopping = False
        # The turn codex is running, ours or one it started by itself.
        self.active_turn_id: Optional[str] = None
        # One in-flight turn at a time in v1. The future resolves when the
        # matching ``turn/completed`` notification arrives.
        self._turn_completed: Optional["asyncio.Future[None]"] = None
        # Id of the turn ``_turn_completed`` waits for, once its request is
        # answered; ``thread/compact/start`` answers without one.
        self._own_turn_id: Optional[str] = None
        # Turns that completed before that answer was read; ours may be among
        # them.
        self._completed_before_start: "set[Optional[str]]" = set()
        self.goal_status: Optional[str] = None
        self._model_provider: Optional[str] = None
        self._custom_model_server: Optional[str] = None
        self._retry_noted_turn_id: Optional[str] = None
        self._shown_turn_error: Optional[tuple[Optional[str], Optional[str]]] = None
        self._subagents = CodexSubAgents()
        # Commands codex has running: item id -> (turn id, process id).
        self._running_commands: Dict[str, tuple[str, str]] = {}
        # True between sending ``turn/start`` and it resolving (or failing).
        # ``interrupt`` consults this so a Stop that lands before the turn id
        # arrives waits for identification instead of mis-firing.
        self._turn_start_pending = False
        # Set once ``active_turn_id`` is known (or the turn/start attempt ends).
        # ``interrupt`` waits on it to target the turn that is actually starting.
        self._turn_identified: asyncio.Event = asyncio.Event()
        # Set on aclose so the status watchdog loop exits.
        self._closed = False
        self._watchdog_task: Optional["asyncio.Task[None]"] = None
        # Holds the fire-and-forget task spawned by ``_on_transport_closed`` so
        # it isn't garbage-collected mid-flight (asyncio keeps only a weak ref).
        self._close_task: Optional["asyncio.Task[None]"] = None

        # Live context-window + rate-limit usage stamped onto
        # instance_metadata.usage. Context is captured from tokenUsage
        # notifications during the turn and flushed at turn/completed; rate
        # limits flush immediately. ``_usage_last_core`` dedupes PATCHes.
        self._usage = UsageState()
        self._usage_last_core: Optional[dict] = None

        # Permission registry reuses the existing FIFO machinery from the
        # claude_code path so the WS routing semantics stay aligned across
        # agent types. Codex's ``acceptForSession`` is protocol-native; we
        # don't need vicoa-side caching.
        self._permission_registry = PermissionReplyRegistry()
        self._next_permission_id = 1

        # AskUserQuestion registry — same shape as claude's, keyed by a
        # vicoa-side ``request_id`` we mint per ``item/tool/requestUserInput``
        # call. The dashboard echoes ``request_id`` back inside the control
        # reply so the right pending future resolves.
        self._auq_registry = auq.AskUserQuestionRegistry()

        # Wire transport callbacks back into this session.
        self.transport.on_notification = self._handle_notification
        # Fires only on unexpected codex death (read-loop EOF/error). Unblocks a
        # turn parked on ``await completed`` — which isn't a transport request,
        # so the transport's fail-pending can't reach it — without waiting for
        # the 600s silence watchdog.
        self.transport.on_close = self._on_transport_closed
        self.transport.register_request_handler(
            "item/commandExecution/requestApproval",
            self._handle_command_approval,
        )
        self.transport.register_request_handler(
            "item/fileChange/requestApproval",
            self._handle_file_change_approval,
        )
        # AUQ (``item/tool/requestUserInput``): structured questions. v1
        # stub auto-cancels so codex doesn't block waiting on a human.
        # Reusing ``auq.AskUserQuestionRegistry`` for real wire-up is a
        # follow-up slice.
        self.transport.register_request_handler(
            "item/tool/requestUserInput",
            self._handle_user_input_request,
        )
        # ``item/permissions/requestApproval`` (extra fs / network grants).
        # Plan \xa76 v1 stub: auto-reply empty grant, scope=turn. Surfacing a
        # real UI for this is deferred.
        self.transport.register_request_handler(
            "item/permissions/requestApproval",
            self._handle_permissions_request,
        )

    async def start(self, *, report: bool = True) -> None:
        """Bring codex up and open the thread.

        ``report=False`` (a prewarmed session, not registered yet) skips the two
        server writes at the end; the runner calls :py:meth:`report_started` or
        :py:meth:`persist_thread_id` once the session row exists.
        """
        await self.transport.start()
        # Start the silence watchdog now; it no-ops until a turn is open, so
        # running it across bring-up costs nothing and covers every return path.
        if self._watchdog_task is None:
            self._watchdog_task = asyncio.create_task(self._run_status_watchdog())
        await self.transport.send_request(
            "initialize",
            {"clientInfo": _CLIENT_INFO, "capabilities": {"experimentalApi": True}},
        )
        self.transport.notify("initialized", {})

        if self.thread_id is not None:
            try:
                result = await self.transport.send_request(
                    "thread/resume",
                    {"threadId": self.thread_id, **self._thread_params()},
                )
                self.thread_id = result.get("thread", {}).get("id", self.thread_id)
                self._model_provider = result.get("modelProvider")
                # Resuming can hand back a different id; persist so the *next*
                # resume targets the thread codex actually continued.
                if report:
                    await self.report_started()
                return
            except Exception as exc:
                # Codex CLI upgrade with thread-file schema change, deletion
                # by user, or not_found / invalid_argument from codex itself.
                # Falling through to thread/start is silent and correct; log
                # at WARN so daemon operators can see the cadence.
                logger.warning(
                    "codex thread/resume failed for thread_id=%s; falling back "
                    "to thread/start: %s",
                    self.thread_id,
                    exc,
                )
                self.thread_id = None

        result = await self.transport.send_request(
            "thread/start", self._thread_params()
        )
        self.thread_id = result["thread"]["id"]
        self._model_provider = result.get("modelProvider")
        if report:
            await self.report_started()

    def _thread_params(self) -> Dict[str, Any]:
        params: Dict[str, Any] = {"cwd": self.cwd}
        if self.system_prompt and self.system_prompt.strip():
            params["developerInstructions"] = self.system_prompt.strip()
        return params

    async def report_started(self) -> None:
        """Record the thread id and show the session as waiting for input."""
        await self._persist_thread_id()
        await self._set_status(_STATUS_AWAITING_INPUT)

    async def persist_thread_id(self) -> None:
        """Record the thread id only (a prewarmed session whose first turn is
        starting right away sets its own status)."""
        await self._persist_thread_id()

    def hold_agent_posts_until(self, task: "asyncio.Task[Any]") -> None:
        """Hold every agent message until ``task`` (the prompt's POST) is done."""
        self._agent_post_gate = task

    async def _wait_agent_post_gate(self) -> None:
        gate = self._agent_post_gate
        if gate is None or gate.done():
            return
        try:
            await asyncio.shield(gate)
        except asyncio.CancelledError:
            if not gate.cancelled():
                raise  # we were cancelled, not the POST
        except Exception:  # noqa: BLE001, S110 - a failed display POST must not block replies
            pass

    async def load_custom_model_server(self) -> None:
        """Asked ahead of time: the read loop waits for each notification's
        handler, so a request sent while handling a failed turn would never see
        its answer."""
        try:
            result = await self.transport.send_request(
                "config/read", {"cwd": self.cwd}, timeout=_CONFIG_READ_TIMEOUT
            )
            self._custom_model_server = custom_model_server(
                self._model_provider, result.get("config") or {}
            )
        except Exception as exc:
            logger.info("codex session: config/read unavailable (%s)", exc)

    async def discover_and_report_models(self) -> None:
        """Query codex ``model/list`` and PATCH the machine's real models onto
        session_config for the mid-session gear.

        Mirrors the ACP agents' live-model reporting
        (``acp_base._report_live_session_state``) but sourced from codex's
        ``model/list`` RPC, which returns the account/version-filtered set (with
        the true default) rather than the static catalog's version-agnostic
        guess. ``model/list`` is global to the app-server, so this is
        thread-independent and safe to run once after bring-up.

        Best-effort: an older codex without ``model/list``, an unresponsive
        server, or an auth error leaves ``available_models`` empty and the
        static agent-catalog list remains the picker fallback.
        """
        raw_models: List[Any] = []
        cursor: Optional[str] = None
        try:
            for _ in range(20):  # bounded pagination guard
                params: Dict[str, Any] = {"includeHidden": True}
                if cursor:
                    params["cursor"] = cursor
                result = await self.transport.send_request(
                    "model/list", params, timeout=_MODEL_LIST_TIMEOUT
                )
                raw_models.extend(result.get("data") or [])
                cursor = result.get("nextCursor")
                if not cursor:
                    break
        except Exception as exc:
            logger.info(
                "codex session: model/list unavailable (%s); using static catalog",
                exc,
            )
            return

        entries = codex_entries(raw_models)
        default_id = next((m["id"] for m in entries if m.get("is_default")), None)
        # The gear reads current_model (falling back to model).
        current = self.model or default_id
        # Released apps list every model they get, so of the hidden ones only
        # the running one goes in.
        models = [m for m in entries if not m.get("hidden") or m["id"] == current]
        self.available_models = models
        self.discovered_default_model = default_id
        if not models:
            return
        delta: Dict[str, Any] = {"available_models": models}
        if current:
            delta["current_model"] = current
        try:
            await self.vicoa_client.patch_agent_instance(
                self.instance_id, session_config=delta
            )
            logger.info(
                "codex session: reported %d live models (default=%s, current=%s)",
                len(models),
                default_id,
                current,
            )
        except Exception:
            logger.warning(
                "codex session: failed to PATCH available_models (non-fatal)",
                exc_info=True,
            )

    async def on_user_message(
        self, text: str, attachments: "tuple[AttachmentRef, ...]" = ()
    ) -> None:
        if self.thread_id is None:
            raise RuntimeError("session not started")
        completed = await self._open_turn()
        logger.info(
            "codex session: starting turn (thread=%s, model=%s, user_text=%r)",
            self.thread_id,
            self.model,
            text[:80],
        )
        input_items = (
            await self._build_input_items(text, attachments)
            if attachments
            else [{"type": "text", "text": text}]
        )
        params: Dict[str, Any] = {
            "threadId": self.thread_id,
            "input": input_items,
        }
        if self.model:
            params["model"] = self.model
        if self.effort:
            params["effort"] = self.effort
        params.update(self._permission_mode_overrides())
        await self._run_open_turn(
            completed, "turn/start", params, failure="Codex couldn't start"
        )

    async def compact(self) -> None:
        completed = await self._open_turn()
        await self._run_open_turn(
            completed,
            "thread/compact/start",
            {"threadId": self.thread_id},
            failure="Codex couldn't compact the conversation",
        )

    async def review(self, instructions: str) -> None:
        """The result arrives as an ordinary agent message."""
        completed = await self._open_turn()
        await self._push_thread_settings()
        await self._run_open_turn(
            completed,
            "review/start",
            {"threadId": self.thread_id, "target": review_target(instructions)},
            failure="Codex couldn't start the review",
        )

    async def _open_turn(self) -> "asyncio.Future[None]":
        """Get ready for a turn of ours; the future resolves when it completes.

        Call it before sending the request that starts the turn: the reader can
        process turn/completed before the sender resumes from send_request.
        """
        completed: "asyncio.Future[None]" = asyncio.get_running_loop().create_future()
        self._turn_completed = completed
        self._own_turn_id = None
        self._completed_before_start.clear()
        # Mark a turn/start in flight and clear the identification gate so an
        # interrupt racing this send waits for the turn id rather than missing
        # the turn about to start.
        self._turn_start_pending = True
        self._turn_identified.clear()
        await self._set_status(_STATUS_ACTIVE)
        return completed

    async def _run_open_turn(
        self,
        completed: "asyncio.Future[None]",
        method: str,
        params: Dict[str, Any],
        *,
        failure: str,
    ) -> None:
        try:
            try:
                result = await self.transport.send_request(
                    method, params, timeout=_TURN_START_TIMEOUT
                )
            except asyncio.CancelledError:
                raise
            except CodexTransportClosed:
                # codex is gone. ``_on_transport_closed`` already reported the
                # death (with stderr) and settles the row; just unwind quietly
                # and make sure the row isn't left ACTIVE for this attempt.
                logger.warning("codex session: %s aborted — transport closed", method)
                await self._set_status(_STATUS_AWAITING_INPUT)
                return
            except Exception as exc:
                # turn/start stalled past its bound or codex rejected the turn
                # (e.g. model not allowed on this auth tier). Neither drives a
                # turn/completed, so without settling here the row stays ACTIVE
                # forever and the message is silently lost. Surface the reason
                # BEFORE settling — an agent-message POST re-opens the row as
                # ACTIVE, so the order matters (mirrors _handle_turn_completed).
                logger.warning("codex session: %s failed: %s", method, exc)
                await self._send_error_to_vicoa({"message": str(exc)}, prefix=failure)
                await self._set_status(_STATUS_AWAITING_INPUT)
                return
            # Real shape (codex 0.144.5 TurnStartResponse): {turn: {id,
            # status, ...}}. Plan said turnId at the top level — wrong;
            # corrected after observing live wire trace.
            # When codex was already running a turn it had started by itself,
            # this is that turn: the message went into it.
            turn = result.get("turn") or {}
            own_id = turn.get("id")
            self._own_turn_id = own_id
            self._turn_start_pending = False
            logger.info("codex session: turn started (turnId=%s)", own_id)
            if own_id in self._completed_before_start or (
                own_id is None and self._completed_before_start
            ):
                return
            if own_id is not None:
                self.active_turn_id = own_id
                # Turn identified: release any interrupt waiting on the id.
                self._turn_identified.set()
            # ``thread/compact/start`` answers without a turn; ``turn/started``
            # names it.
            await completed
            logger.info("codex session: turn complete (turnId=%s)", own_id)
        finally:
            # Unblock any interrupt waiter even when turn/start raised (timeout,
            # transport closed) — it will see active_turn_id is None and settle.
            self._turn_start_pending = False
            self._turn_identified.set()
            self._turn_completed = None
            if self.active_turn_id == self._own_turn_id:
                self.active_turn_id = None
            self._own_turn_id = None

    async def _run_status_watchdog(self) -> None:
        """Settle the status row when codex goes silent mid-turn.

        Codex normally drives ``ACTIVE -> AWAITING_INPUT`` from
        ``turn/completed``. If it drops that notification (app-server hiccup,
        lost frame) the turn coroutine parks on ``await completed`` forever and
        the row stays ``ACTIVE`` — only a user interrupt recovers it. This loop
        watches the transport's last-inbound-frame time and, after a long gap
        with a turn still open and no human reply pending, settles the row and
        unwedges the parked turn.

        Like claude_code's watchdog this NEVER stops the transport reader — a
        turn that resumes after the settle simply re-opens and re-marks the
        session ACTIVE via its normal notification path.
        """
        while not self._closed:
            try:
                await asyncio.sleep(_STATUS_WATCHDOG_INTERVAL)
            except asyncio.CancelledError:
                return
            if self._closed or self.stopping:
                continue
            # Nothing to settle unless a turn is actually in flight.
            if not self.turn_open:
                continue
            # A pending human reply is a legitimate reason for codex to be quiet.
            if (
                self._permission_registry.has_pending()
                or self._auq_registry.has_pending()
            ):
                continue
            idle = asyncio.get_running_loop().time() - self.transport.last_activity
            if idle < _STATUS_SETTLE_IDLE_SECONDS:
                continue
            logger.warning(
                "codex session: no app-server output for %.0fs with a turn open; "
                "settling status to AWAITING_INPUT (transport reader stays open, "
                "later output re-activates the session)",
                idle,
            )
            await self._settle_stalled_turn()

    def _on_transport_closed(self, reason: str) -> None:
        """Transport read-loop reported codex died unexpectedly.

        Sync callback invoked on the event loop from the reader task. Unblock a
        turn parked on ``await completed`` (resolving the future lets
        ``on_user_message`` unwind and clear ``active_turn_id``), then schedule
        the async status settle + error surface. No-op once we're closing —
        aclose never triggers this path, but a shutdown racing a real death
        might.
        """
        if self._closed:
            return
        self.active_turn_id = None
        fut = self._turn_completed
        if fut is not None and not fut.done():
            fut.set_result(None)
        self._close_task = asyncio.create_task(
            self._handle_unexpected_transport_close(reason)
        )

    async def _handle_unexpected_transport_close(self, reason: str) -> None:
        logger.warning("codex session: transport closed unexpectedly: %s", reason)
        # Surface BEFORE settling: an agent-message POST re-opens the row as
        # ACTIVE (requires_user_input defaults False), so a settle-then-post
        # order would leave the stale spinner. The reason carries codex's
        # stderr tail when the spawn layer captured one.
        await self._send_error_to_vicoa(
            {"message": reason}, prefix="Codex exited unexpectedly"
        )
        await self._set_status(_STATUS_AWAITING_INPUT)

    async def _settle_stalled_turn(self) -> None:
        """Resolve a wedged turn: flip status, flush usage, unpark the awaiter.

        Resolving ``_turn_completed`` lets the parked ``on_user_message``
        coroutine unwind (clearing ``active_turn_id`` in its finally) so the
        session accepts the next message. A ``turn/completed`` that arrives
        afterwards is harmless — the future is already done and gets cleared.
        """
        self.active_turn_id = None
        await self._set_status(_STATUS_AWAITING_INPUT)
        await self._flush_usage()
        fut = self._turn_completed
        if fut is not None and not fut.done():
            fut.set_result(None)

    async def aclose(self) -> None:
        self._closed = True
        if self._watchdog_task is not None and not self._watchdog_task.done():
            self._watchdog_task.cancel()
            try:
                await self._watchdog_task
            except (asyncio.CancelledError, Exception):
                pass
            self._watchdog_task = None
        self._permission_registry.cancel_all()
        self._auq_registry.cancel_all()
        await self.transport.aclose()

    async def interrupt(self) -> bool:
        """Cooperatively cancel the in-flight turn (plan \xa712 Layers 1+2).

        Order:
          1. Cancel pending permission/AUQ futures so their handlers reply
             with ``decision: cancel`` instead of waiting on the user.
          2. Pause an active goal, or codex would start its next turn at once.
          3. Send ``turn/interrupt`` to codex.
          4. End the commands that turn started: codex leaves them running.

        Layer 3 (SIGTERM/SIGKILL escalation when codex doesn't honor the
        interrupt) lives in ``CodexSubprocess.aclose`` at the daemon layer.

        When there is no turn to interrupt we still settle the row on
        AWAITING_INPUT. Codex normally drives that transition from
        ``turn/completed``, but a Stop pressed with no active turn — the row
        showing a stale ACTIVE, or the click landing in the window between
        ``turn/start`` being sent and its response arriving — used to return
        silently, leaving the dashboard stuck on "active" with no way to
        clear it.

        Returns False when codex didn't take it: no ``turn/completed`` will follow.
        """
        # Cancel any pending permission prompts first: their handlers are
        # awaiting registry futures; cancelling unblocks them and they
        # respond with decision=cancel. Same for AUQ — pending questions
        # resolve with empty answers (codex's cancel signal).
        self._permission_registry.cancel_all()
        self._auq_registry.cancel_all()

        if self.goal_status == GOAL_ACTIVE:
            try:
                await self._set_goal({"status": "paused"})
            except Exception as exc:
                logger.warning("codex interrupt: couldn't pause the goal: %s", exc)

        # If a turn/start is mid-flight, its id hasn't landed yet. Wait briefly
        # for identification so we interrupt the turn that's actually starting
        # instead of no-op'ing on ``active_turn_id is None``. Bounded so a
        # Stop with genuinely no turn (or a wedged handshake) still settles.
        if self.active_turn_id is None and self._turn_start_pending:
            try:
                await asyncio.wait_for(
                    self._turn_identified.wait(), timeout=_INTERRUPT_IDENTIFY_TIMEOUT
                )
            except asyncio.TimeoutError:
                logger.warning(
                    "codex interrupt: turn/start did not identify within %.0fs; "
                    "settling status",
                    _INTERRUPT_IDENTIFY_TIMEOUT,
                )

        turn_id = self.active_turn_id
        if turn_id is None or self.thread_id is None:
            await self.mark_awaiting_input()
            return True
        try:
            await self.transport.send_request(
                "turn/interrupt",
                {"threadId": self.thread_id, "turnId": turn_id},
                timeout=_INTERRUPT_TIMEOUT,
            )
        except Exception as exc:
            # Codex may already be tearing down or have closed the transport.
            # Don't raise — the caller's job is "make a best-effort stop".
            logger.warning("codex turn/interrupt failed: %s", exc)
            # No turn/completed is coming if the request never landed, so
            # settle the status here instead of leaving the row on ACTIVE.
            await self.mark_awaiting_input()
            return False
        await self._end_commands(turn_id)
        return True

    async def _end_commands(self, turn_id: str) -> None:
        async def end(process_id: str) -> None:
            try:
                await self.transport.send_request(
                    "thread/backgroundTerminals/terminate",
                    {"threadId": self.thread_id, "processId": process_id},
                    timeout=_END_COMMAND_TIMEOUT,
                )
            except Exception as exc:
                # A codex too old for this call, or one that is shutting down.
                # The turn itself has stopped either way.
                logger.warning("codex: could not end a running command: %s", exc)

        await asyncio.gather(
            *(
                end(process_id)
                for command_turn_id, process_id in self._running_commands.values()
                if command_turn_id == turn_id
            )
        )

    @property
    def turn_open(self) -> bool:
        return self.active_turn_id is not None or (
            self._turn_completed is not None and not self._turn_completed.done()
        )

    async def mark_awaiting_input(self) -> None:
        await self._set_status(_STATUS_AWAITING_INPUT)

    async def steer(
        self, text: str, attachments: "tuple[AttachmentRef, ...]" = ()
    ) -> bool:
        """Deliver a user message into the *running* turn via ``turn/steer``.

        Codex takes the input at its next safe boundary (after the current
        tool call, before the next model request) without aborting the turn —
        the same path the Codex TUI uses for Enter-while-working. Returns
        True once codex accepted the steer; False when there is no active
        turn to steer or codex rejected it, so the caller can leave the
        message in the ordinary queue instead. Never raises for a rejection:

        * ``expectedTurnId`` is a server-side precondition, so a turn that
          completed between the user's click and this call fails cleanly
          rather than steering the *next* turn.
        * ``activeTurnNotSteerable`` (review / compact turns) and a codex too
          old to know the method both surface as a JSON-RPC error.

        Same identification wait as :py:meth:`interrupt`: a ``turn/start``
        still in flight has no id yet, so give it a moment to land.
        """
        if self.active_turn_id is None and self._turn_start_pending:
            try:
                await asyncio.wait_for(
                    self._turn_identified.wait(), timeout=_INTERRUPT_IDENTIFY_TIMEOUT
                )
            except asyncio.TimeoutError:
                logger.warning("codex steer: turn/start did not identify in time")
        turn_id = self.active_turn_id
        if turn_id is None or self.thread_id is None:
            logger.info("codex steer: no active turn; leaving message queued")
            return False
        input_items = (
            await self._build_input_items(text, attachments)
            if attachments
            else [{"type": "text", "text": text}]
        )
        if not input_items:
            return False
        try:
            await self.transport.send_request(
                "turn/steer",
                {
                    "threadId": self.thread_id,
                    "expectedTurnId": turn_id,
                    "input": input_items,
                },
                timeout=_STEER_TIMEOUT,
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            # Not steerable (review/compact), turn already over, method
            # unknown to this codex, or transport gone — all mean "run it as
            # the next turn instead"; the caller owns that fallback.
            logger.warning("codex turn/steer rejected: %s", exc)
            return False
        logger.info("codex session: steered turn %s (user_text=%r)", turn_id, text[:80])
        return True

    async def run_goal_command(self, args: str) -> str:
        """Returns what to tell the user. Setting or resuming a goal starts no
        turn here: codex starts turns by itself until the goal is done."""
        action = args.lower()
        try:
            if action in ("pause", "resume"):
                if await self._get_goal() is None:
                    return NO_GOAL
                if action == "pause":
                    await self._set_goal({"status": "paused"})
                    return "Goal paused. `/goal resume` continues it."
                await self._push_thread_settings()
                await self._set_goal({"status": GOAL_ACTIVE})
                return "Goal resumed."
            if action == "clear":
                return "Goal cleared." if await self._clear_goal() else NO_GOAL
            goal = await self._get_goal()
            if not args:
                return describe_goal(goal) if goal else NO_GOAL
            if goal is not None:
                # A new objective on the old goal would keep its token count.
                await self._clear_goal()
            await self._push_thread_settings()
            await self._set_goal({"objective": args, "status": GOAL_ACTIVE})
            return "Goal set. Codex works until it is done; `/goal pause` pauses it."
        except CodexRequestError as exc:
            return f"⚠️ Codex couldn't change the goal: {exc.message}"
        except (CodexTransportClosed, TimeoutError) as exc:
            return f"⚠️ Codex couldn't change the goal: {exc}"

    async def _get_goal(self) -> Optional[Dict[str, Any]]:
        result = await self.transport.send_request(
            "thread/goal/get", {"threadId": self.thread_id}, timeout=_GOAL_TIMEOUT
        )
        return result.get("goal")

    async def _set_goal(self, change: Dict[str, str]) -> None:
        await self.transport.send_request(
            "thread/goal/set",
            {"threadId": self.thread_id, "origin": "user", **change},
            timeout=_GOAL_TIMEOUT,
        )
        self.goal_status = change["status"]

    async def _clear_goal(self) -> bool:
        result = await self.transport.send_request(
            "thread/goal/clear",
            {"threadId": self.thread_id, "origin": "user"},
            timeout=_GOAL_TIMEOUT,
        )
        self.goal_status = None
        return bool(result.get("cleared"))

    async def _push_thread_settings(self) -> None:
        """These otherwise ride on ``turn/start``, which a review and the turns
        codex starts for a goal don't have. Best-effort."""
        settings: Dict[str, Any] = dict(self._permission_mode_overrides())
        if self.model:
            settings["model"] = self.model
        if self.effort:
            settings["effort"] = self.effort
        if not settings:
            return
        try:
            await self.transport.send_request(
                "thread/settings/update",
                {"threadId": self.thread_id, **settings},
                timeout=_SETTINGS_TIMEOUT,
            )
        except Exception as exc:
            logger.warning("codex thread/settings/update failed: %s", exc)

    async def settings_changed(self) -> None:
        if self.goal_status == GOAL_ACTIVE:
            await self._push_thread_settings()

    async def settle_if_idle(self) -> None:
        """A posted message marks the session ACTIVE; undo that unless a turn is
        running."""
        if not self.turn_open:
            await self.mark_awaiting_input()

    def try_resolve_pending_reply(self, text: str) -> bool:
        """Resolve an open permission prompt or question with ``text``.

        Returns True when the text was consumed as the reply. The runner calls
        this in ``_route`` BEFORE enqueuing a message onto the serialized turn
        queue — a reply must resolve inline, since the turn awaiting it is
        exactly what would drain the queue, so queuing the reply behind that
        turn would deadlock.
        """
        if not text:
            return False
        if self._permission_registry.has_pending():
            return self._permission_registry.resolve_text(text)
        if self._auq_registry.has_pending():
            return self._auq_registry.resolve(auq.typed_answer(text))
        return False

    async def deliver_user_message(
        self, text: str, attachments: "tuple[AttachmentRef, ...]" = ()
    ) -> None:
        """Run one turn for a user message (or resolve a pending permission).

        Order: a pending permission reply resolves inline first (FIFO); AUQ and
        the new-message-during-pending-permission auto-cancel both land in later
        slices. Turn serialization and burst-coalescing live one layer up in
        ``CodexNativeRunner`` (single consumer over ``_turn_queue``), so this
        method stays a one-turn primitive that its callers await to completion.
        """
        if text and self._permission_registry.has_pending():
            if self._permission_registry.resolve_text(text):
                return
        await self.on_user_message(text, attachments)

    async def _build_input_items(
        self, text: str, attachments: "tuple[AttachmentRef, ...]"
    ) -> List[Dict[str, Any]]:
        """Build ``turn/start`` input items, downloading attachments to files.

        Every attachment is parked under ``~/.vicoa/attachments/<instance>``.
        Images are passed natively as ``localImage`` items (camelCase tag,
        app-server-protocol v2 ``UserInput``); other files are referenced by
        path in a text note that Codex opens with its own file tools. Failed
        downloads degrade to a text note so the agent knows something was meant
        to be attached.
        """
        image_items: List[Dict[str, Any]] = []
        notes: List[str] = []
        for ref in attachments:
            try:
                data, mime_type = await self.vicoa_client.download_attachment(ref.id)
                local = save_attachment(
                    attachments_dir(self.instance_id), ref, data, mime_type
                )
                if is_image_mime(mime_type):
                    image_items.append({"type": "localImage", "path": str(local.path)})
                else:
                    notes.append(attachment_note(local))
            except Exception:
                logger.exception(
                    "codex session: failed to download attachment %s", ref.id
                )
                notes.append(unavailable_note(ref))

        full_text = "\n".join(part for part in [text, *notes] if part)
        items: List[Dict[str, Any]] = []
        if full_text:
            items.append({"type": "text", "text": full_text})
        items.extend(image_items)
        return items

    async def _handle_command_approval(self, params: Dict[str, Any]) -> Dict[str, Any]:
        return await self._run_permission_prompt(
            render_command_permission_prompt(params)
        )

    async def _handle_file_change_approval(
        self, params: Dict[str, Any]
    ) -> Dict[str, Any]:
        return await self._run_permission_prompt(
            render_file_change_permission_prompt(params)
        )

    async def _run_permission_prompt(self, body: str) -> Dict[str, Any]:
        request_id = f"perm-{self._next_permission_id}"
        self._next_permission_id += 1
        fut = self._permission_registry.create(request_id)
        try:
            await self._wait_agent_post_gate()
            await self.vicoa_client.send_message(
                content=body,
                agent_type=self.agent_type,
                agent_instance_id=self.instance_id,
                requires_user_input=True,
                poll_for_reply=False,
            )
            reply = await fut
        except asyncio.CancelledError:
            # Session shutdown, transport close, or interrupt cancelled the
            # registry future. Tell codex to cancel this tool call.
            return {"decision": DECISION_CANCEL}
        return {"decision": parse_decision(reply)}

    async def _handle_user_input_request(
        self, params: Dict[str, Any]
    ) -> Dict[str, Any]:
        """Surface ``item/tool/requestUserInput`` (Codex AskUserQuestion) to
        the dashboard's structured picker.

        Codex request shape (per ``codex-rs/protocol/src/request_user_input.rs``):
        ``{threadId, turnId, itemId, questions: [{id, header, question,
        isOther, isSecret, options?: [{label, description}]}]}``

        Codex response shape:
        ``{answers: {<question.id>: {answers: [<label>...]}}}`` -- a map
        keyed by the per-question ``id`` whose value is a list of selected
        labels (or free-text strings when the question is text-mode).
        Empty map signals cancel.

        Routing: the user's reply arrives as a vicoa control message which
        ``CodexNativeRunner._route`` -> ``maybe_route_auq_reply`` decodes and
        feeds into ``_auq_registry``. We await that future here and shape
        the decoded answers back into codex's keyed-by-question.id format.
        """
        questions = params.get("questions") or []
        if not isinstance(questions, list) or not questions:
            # No questions to ask; reply with empty answers (cancel).
            return {"answers": {}}

        request_id = uuid.uuid4().hex
        future = self._auq_registry.create(request_id)
        metadata = auq.build_metadata(
            questions=[_codex_question_to_vicoa(q) for q in questions],
            prompt=auq.ASK_USER_QUESTION_PROMPT_LABEL,
            tool_use_id=params.get("itemId"),
            request_id=request_id,
        )
        try:
            try:
                await self._wait_agent_post_gate()
                response = await self.vicoa_client.send_message(
                    content=auq.ASK_USER_QUESTION_PROMPT_LABEL,
                    agent_type=self.agent_type,
                    agent_instance_id=self.instance_id,
                    requires_user_input=True,
                    poll_for_reply=False,
                    message_metadata=metadata,
                )
            except Exception:
                logger.exception("codex AUQ: failed to POST prompt; cancelling request")
                return {"answers": {}}
            message_id = getattr(response, "message_id", None)
            self._auq_registry.bind_message_id(request_id, message_id)
            try:
                decoded = await asyncio.wait_for(future, timeout=_AUQ_TIMEOUT_SECONDS)
            except asyncio.TimeoutError:
                logger.warning(
                    "codex AUQ %s timed out after %ds; cancelling",
                    request_id,
                    _AUQ_TIMEOUT_SECONDS,
                )
                return {"answers": {}}
            except asyncio.CancelledError:
                # Session shutdown or interrupt cancelled the future. Tell
                # codex this AUQ was cancelled.
                return {"answers": {}}
        finally:
            self._auq_registry.cancel(request_id)

        if decoded.get("cancelled"):
            return {"answers": {}}
        return {"answers": _build_codex_answers(questions, decoded)}

    async def maybe_route_auq_reply(self, content: str) -> bool:
        """Try to resolve an in-flight AUQ from a dashboard control reply.

        Returns True if the message was a recognised AUQ reply (regardless
        of whether a future was waiting for it). Callers should NOT also
        route the same content to ``deliver_user_message`` — that would
        cause an AUQ reply to also start a new turn.
        """
        decoded = auq.decode_reply(content)
        if decoded is None:
            return False
        self._auq_registry.resolve(decoded)
        return True

    async def _handle_permissions_request(
        self, params: Dict[str, Any]
    ) -> Dict[str, Any]:
        """v1 stub for ``item/permissions/requestApproval``.

        Codex asks for additional fs/network grants mid-session. We reply
        with an empty grant scoped to the current turn — equivalent to
        "don't broaden anything, but don't cancel either". Surfacing the
        requested entries to the user lands in a follow-up slice.
        """
        logger.info(
            "codex emitted item/permissions/requestApproval; auto-stubbing empty "
            "grant (v1 stub). params=%r",
            params,
        )
        return {"permissions": {}, "scope": "turn"}

    async def _handle_notification(self, method: str, params: Dict[str, Any]) -> None:
        if method == "item/started":
            self._track_command(params)
            return
        if method == "item/completed":
            item = params.get("item") or {}
            self._running_commands.pop(item.get("id", ""), None)
            await self._handle_item(
                item, thread_id=params.get("threadId"), turn_id=params.get("turnId")
            )
            return
        if method == "turn/started":
            await self._handle_turn_started(params)
            return
        if method == "turn/completed":
            await self._handle_turn_completed(params)
            return
        if method == "thread/goal/updated":
            await self._handle_goal_updated(params)
            return
        if method == "thread/goal/cleared":
            if self._is_this_thread(params):
                self.goal_status = None
            return
        if method == "thread/tokenUsage/updated":
            # Per-conversation context window. Fires several times per turn;
            # store the latest and flush once at turn/completed to avoid
            # spamming broadcasts.
            if self._is_this_thread(params):
                self._usage.set_context(
                    usage_mod.codex_context(params.get("tokenUsage"))
                )
            return
        if method == "account/rateLimits/updated":
            # Session/weekly quota snapshot (full, unlike Claude's per-window
            # events). Flush immediately so a limit warning isn't delayed to
            # the end of the turn.
            if self._usage.set_limits(usage_mod.codex_limits(params.get("rateLimits"))):
                await self._flush_usage()
            return
        if method == "error":
            await self._handle_error_notification(params)
            return
        # Unhandled notifications are logged at DEBUG. Notifications like
        # ``item/agentMessage/delta`` and ``hook/started`` fire dozens of
        # times per turn — at INFO they drown out the actually-useful
        # lines. With --debug, they're still available.
        logger.debug("codex session: ignoring notification method=%s", method)

    def _is_this_thread(self, params: Dict[str, Any]) -> bool:
        """False for a sub-agent's thread, whose events come the same way."""
        return params.get("threadId") in (None, self.thread_id)

    async def _handle_turn_started(self, params: Dict[str, Any]) -> None:
        """For an active goal codex starts turns by itself; Stop, Steer and the
        watchdog need their id."""
        turn_id = (params.get("turn") or {}).get("id")
        if turn_id is None or not self._is_this_thread(params):
            return
        self.active_turn_id = turn_id
        self._turn_identified.set()
        if self.status != _STATUS_ACTIVE:
            await self._set_status(_STATUS_ACTIVE)

    async def _handle_goal_updated(self, params: Dict[str, Any]) -> None:
        status = (params.get("goal") or {}).get("status")
        if not isinstance(status, str) or not self._is_this_thread(params):
            return
        notice = goal_end_notice(self.goal_status, status)
        self.goal_status = status
        if notice is None:
            return
        await self._post_agent_message(notice)
        await self.settle_if_idle()

    async def _handle_turn_completed(self, params: Dict[str, Any]) -> None:
        if not self._is_this_thread(params):
            return
        # Real shape: {threadId, turn: {id, status, error, ...}}. Plan said
        # {threadId, turnId} — wrong; this corrects after live trace.
        turn = params.get("turn") or {}
        turn_id = turn.get("id")
        if turn_id is None or turn_id == self.active_turn_id:
            self.active_turn_id = None
        status = turn.get("status")
        error = turn.get("error")
        if status == "failed" and error:
            # Surface the failure to the chat. The model's apology won't
            # arrive because the request was rejected upstream (e.g. model
            # not allowed on the user's auth tier) — without this, the user
            # types a message and nothing happens, ever.
            await self._show_turn_error(turn_id, error)
        # With an active goal codex goes straight on to its next turn.
        turn_end = status == "completed" and self.goal_status != GOAL_ACTIVE
        await self._set_status(_STATUS_AWAITING_INPUT, turn_end=turn_end)
        # Flush the context window captured from tokenUsage notifications
        # during this turn (rate limits flush eagerly on their own event).
        await self._flush_usage()
        fut = self._turn_completed
        if fut is None or fut.done():
            return
        if self._turn_start_pending:
            self._completed_before_start.add(turn_id)
        elif turn_id is None or self._own_turn_id in (None, turn_id):
            fut.set_result(None)

    async def _persist_thread_id(self) -> None:
        """Record codex's thread id so the session can be resumed later.

        ``thread/resume`` needs the id codex assigned, which lives only in this
        process's memory — when the wrapper exits it is lost and the
        conversation becomes unresumable even though the protocol supports it.

        ``instance_metadata`` is shallow-merged server-side, so this preserves
        sibling keys (notably ``usage``). Best-effort: failing to record the id
        costs a future resume, it must never break the session bringing up now.
        """
        if not (self.vicoa_client and self.instance_id and self.thread_id):
            return
        try:
            await self.vicoa_client.patch_agent_instance(
                self.instance_id,
                instance_metadata={"codex_thread_id": self.thread_id},
            )
        except Exception:
            logger.debug("codex session: failed to persist thread id", exc_info=True)

    async def _flush_usage(self) -> None:
        """PATCH the merged usage blob onto instance_metadata.usage.

        Best-effort: dedupes no-op flushes and swallows errors so a usage
        stamp can never break a turn.
        """
        if not (self.vicoa_client and self.instance_id):
            return
        core = self._usage.core()
        if core is None or core == self._usage_last_core:
            return
        blob = self._usage.blob()
        if blob is None:
            return
        try:
            await self.vicoa_client.patch_agent_instance(
                self.instance_id, instance_metadata={"usage": blob}
            )
            self._usage_last_core = core
        except Exception:
            logger.debug("codex session: failed to flush usage blob", exc_info=True)

    def _permission_mode_overrides(self) -> Dict[str, Any]:
        """Return the turn/start params that realise the vicoa permission_mode.

        Returns an empty dict for ``default`` / unset — codex inherits from
        ``~/.codex/config.toml`` and any thread-level defaults.

        Wire shape verified against codex 0.144.5:
        * ``approvalPolicy``: ``AskForApproval`` string enum
        * ``sandboxPolicy``: object with discriminant ``type`` (camelCase
          variant name); ``readOnly`` / ``workspaceWrite`` / ``dangerFullAccess``
        * ``collaborationMode``: ``{mode: "plan"|"default", settings: {...}}``
          (per ``codex-rs/app-server/tests/suite/v2/plan_item.rs`` fixture).
        """
        if self.permission_mode != PERMISSION_MODE_BYPASS:
            # default / None / unknown: no overrides; codex uses its own config.
            return {}
        overrides: Dict[str, Any] = {
            "approvalPolicy": "never",
            "sandboxPolicy": {"type": "dangerFullAccess"},
        }
        # codex runs the turn on the model named here, and an empty one fails it.
        if self.model:
            overrides["collaborationMode"] = {
                "mode": "default",
                "settings": self._collab_settings(self.model),
            }
        return overrides

    def _collab_settings(self, model: str) -> Dict[str, Any]:
        """Settings sub-object on CollaborationMode; ``model`` is required by
        the Rust ``Settings`` struct."""
        settings: Dict[str, Any] = {"model": model}
        if self.effort:
            settings["reasoning_effort"] = self.effort
        return settings

    async def _set_status(self, new_status: str, *, turn_end: bool = False) -> None:
        """Update local status and best-effort POST to vicoa-server.

        Vicoa-server stores ``instance.status`` as the chat surface label
        (ACTIVE while a turn runs, AWAITING_INPUT once it returns). Without
        this push the dashboard stays stuck on whatever status the row had
        when ``register_agent_instance`` created it — so the user sees
        "ACTIVE" forever after a successful turn.
        """
        self.status = new_status
        # If the session was closed from another client, a racing in-flight
        # turn could re-open the row we were told to shut down. Suppress
        # non-terminal writes once stopping.
        if self.stopping and new_status.upper() not in _WRAPPER_STOP_STATUSES:
            return
        try:
            await self.vicoa_client.update_agent_instance_status(
                self.instance_id, new_status, turn_end=turn_end
            )
        except Exception:
            # Status updates are advisory. Don't crash the session if the
            # network blips or vicoa-server returns 5xx — the next status
            # transition will re-sync.
            logger.warning(
                "codex session: failed to push status=%s to vicoa", new_status
            )

    async def _handle_error_notification(self, params: Dict[str, Any]) -> None:
        error = params.get("error") or {}
        turn_id = params.get("turnId")
        if not self._is_this_thread(params):
            logger.info("codex session: error in a sub-agent's thread: %s", error)
            return
        if params.get("willRetry"):
            logger.info("codex session: error notification (will retry): %s", error)
            if turn_id != self._retry_noted_turn_id:
                self._retry_noted_turn_id = turn_id
                await self._post_agent_message(RETRY_NOTICE)
            return
        await self._show_turn_error(turn_id, error)

    async def _show_turn_error(
        self, turn_id: Optional[str], error: Dict[str, Any]
    ) -> None:
        """Codex sends a failed turn's error twice, in ``error`` and again in
        ``turn/completed``; the chat gets it once."""
        shown = (turn_id, error.get("message"))
        if shown == self._shown_turn_error:
            return
        self._shown_turn_error = shown
        server = self._custom_model_server
        await self._send_error_to_vicoa(
            error,
            prefix="Codex error",
            note=model_server_note(server) if server else None,
        )

    async def _send_error_to_vicoa(
        self, error: Dict[str, Any], *, prefix: str, note: Optional[str] = None
    ) -> None:
        message = error.get("message") if isinstance(error, dict) else None
        if not message:
            message = str(error)
        # codex sometimes wraps a JSON string inside .message (the upstream
        # OpenAI 400 body). Try to unwrap it for readability.
        try:
            import json as _json

            decoded = _json.loads(message)
            inner = (
                decoded.get("error", {}).get("message")
                if isinstance(decoded, dict)
                else None
            )
            if inner:
                message = inner
        except (ValueError, TypeError):
            pass
        body = f"⚠️ **{prefix}:** {message}"
        if note:
            body += f"\n\n{note}"
        logger.warning("codex session: surfacing error to vicoa: %s", message)
        try:
            await self._wait_agent_post_gate()
            await self.vicoa_client.send_message(
                content=body,
                agent_type=self.agent_type,
                agent_instance_id=self.instance_id,
            )
        except Exception:
            logger.exception(
                "codex session: failed to surface error to vicoa: %s", message
            )

    async def _post_agent_message(
        self,
        content: str,
        message_metadata: Optional[Dict[str, Any]] = None,
        message_id: Optional[str] = None,
    ) -> None:
        try:
            await self._wait_agent_post_gate()
            await self.vicoa_client.send_message(
                content=content,
                agent_type=self.agent_type,
                agent_instance_id=self.instance_id,
                message_metadata=message_metadata,
                message_id=message_id,
            )
        except Exception:
            logger.exception("codex session: vicoa send_message failed")

    def _track_command(self, params: Dict[str, Any]) -> None:
        item = params.get("item") or {}
        turn_id, process_id = params.get("turnId"), item.get("processId")
        if item.get("type") == "commandExecution" and turn_id and process_id:
            self._running_commands[item["id"]] = (turn_id, process_id)

    async def _handle_item(
        self,
        item: Dict[str, Any],
        *,
        thread_id: Optional[str] = None,
        turn_id: Optional[str] = None,
    ) -> None:
        self._subagents.observe(item)
        item_type = item.get("type")
        content = render_item(item)
        if content is None:
            logger.info(
                "codex session: item %s rendered to nothing (dropped). keys=%s",
                item_type,
                sorted(item.keys()),
            )
            return
        logger.info(
            "codex session: writing item %s to vicoa (%d chars)",
            item_type,
            len(content),
        )
        # Reasoning items become a collapsed "thinking" card (metadata-tagged)
        # instead of an inline reasoning bubble; the rendered text still rides
        # in ``content`` so pre-card clients degrade to inline text.
        message_metadata: Dict[str, Any] = {}
        if item_type == "reasoning":
            message_metadata.update(build_thinking_metadata("codex"))
        if thread_id is not None and thread_id != self.thread_id:
            message_metadata.update(self._subagents.metadata(thread_id, turn_id, item))
        await self._post_agent_message(
            content,
            message_metadata or None,
            message_id_for(
                self.instance_id, thread_id, turn_id, item.get("id"), content
            ),
        )
        # A command codex left running reports here after its turn ended, when no
        # ``turn/completed`` will follow to settle the row.
        await self.settle_if_idle()
