#!/usr/bin/env python3
"""Headless Codex integration for Vicoa via the native ``codex app-server``.

Daemon entry point. Default codex backend; ``machine_daemon.py`` spawns
this module unconditionally for every ``codex`` agent_type. The legacy
ACP modules (``integrations.headless.codex_acp``,
``vicoa.agents.codex_acp``) remain on disk for rollback / investigation
only.

Lifecycle:
  1. Register the agent_instance with vicoa-server (so the dashboard can
     see it appear).
  2. Spawn ``codex app-server`` via ``codex/spawn.py`` and wire a
     ``CodexAppServerSession`` on top of its stdio.
  3. Stream user messages from vicoa-server; route control commands
     (``interrupt``) to ``session.interrupt()`` and everything else to
     ``session.deliver_user_message()``.
  4. On SIGTERM/SIGINT, cancel cleanly. Always end_session in the finally
     block so the dashboard shows the right final status.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import shutil
import signal
import sys
import threading
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from integrations.headless import auq, control_command
from integrations.headless.agent_switch import (
    Handoff,
    hand_over,
    take_over,
    take_over_token,
)
from integrations.headless.run_with import RUN_WITH_SUPPORT, RunWith, RunWithInbox
from integrations.headless.codex.commands import (
    GOAL_ACTIVE,
    CodexCommand,
    parse_command,
)
from integrations.headless.codex.spawn import (
    CodexSubprocess,
    spawn_codex_app_server,
)
from integrations.headless.codex.transport import CodexRequestError
from integrations.headless.codex_app_server import Answer, CodexAppServerSession
from integrations.headless.session_lifecycle import instance_update_requests_stop
from integrations.utils.heartbeat import AsyncSessionHeartbeat
from protocol.agent_models import is_valid_effort_id
from protocol.codex_modes import is_codex_mode
from protocol.session_messages import has_session_header
from integrations.utils.registration import (
    REGISTRATION_ATTEMPT_TIMEOUT_SECONDS,
    register_with_retry,
    report_fatal_before_registration,
)
from vicoa.agents.codex_acp import read_codex_auth_openai_key
from vicoa.attachments import AttachmentRef, extract_attachment_refs
from vicoa.cli_shim import codex_shell_env
from vicoa.sdk.async_client import AsyncVicoaClient
from vicoa.sdk.exceptions import AuthenticationError
from vicoa.session_markers import clear_session_registered, mark_session_registered
from vicoa.standby import read_go_async, take_standby_request, StandbyDiscarded
from vicoa.session_ws_client import SessionMessagesWsClient
from vicoa.started_session_watcher import StartedSessionWatcher
from vicoa.utils import derive_ws_url, get_project_path


logger = logging.getLogger(__name__)

# A user message on its way to a turn: text, attachments, message id.
QueuedMessage = Tuple[str, Tuple[AttachmentRef, ...], Optional[str]]


def setup_logging(
    session_id: str, *, console_output: bool = True, debug: bool = False
) -> None:
    """Install a per-session log file under ``~/.vicoa/codex_native/<id>.log``.

    Mirrors ``claude_code.setup_logging`` (claude_code.py:142). The file
    handler captures DEBUG always so a session's full wire trace is
    available for post-mortem; the console handler honours --debug.
    """
    root = logging.getLogger()
    # Don't wipe handlers globally — the daemon parent may have installed its
    # own. Only ensure we add our handlers once even on import re-entry.
    if any(
        getattr(h, "_codex_native_session", None) == session_id for h in root.handlers
    ):
        return

    vicoa_dir = Path.home() / ".vicoa"
    log_dir = vicoa_dir / "codex_native"
    log_dir.mkdir(exist_ok=True, parents=True)
    log_file = log_dir / f"{session_id}.log"

    formatter = logging.Formatter(
        "%(asctime)s - %(name)s - %(levelname)s - %(message)s"
    )
    file_handler = logging.FileHandler(log_file)
    file_handler.setLevel(logging.DEBUG)
    file_handler.setFormatter(formatter)
    file_handler._codex_native_session = session_id  # type: ignore[attr-defined]
    root.addHandler(file_handler)

    if console_output:
        # If the parent process already streams to a console, this duplicates
        # — but matches the claude_code shape and keeps `vicoa daemon`'s
        # stdout view useful for live debugging.
        if not any(
            isinstance(h, logging.StreamHandler)
            and not isinstance(h, logging.FileHandler)
            for h in root.handlers
        ):
            console_handler = logging.StreamHandler()
            console_handler.setLevel(logging.DEBUG if debug else logging.INFO)
            console_handler.setFormatter(formatter)
            root.addHandler(console_handler)

    root.setLevel(logging.DEBUG if debug else logging.INFO)
    logger.info("codex_native: logging to %s", log_file)


# This runner can start ``codex app-server`` and open its thread before it
# registers, so a standby launch (``vicoa headless --standby``, see
# ``vicoa.standby``) warms the engine while the user is still typing.
SUPPORTS_ENGINE_STANDBY = True


class CodexNativeRunner:
    """Owns the WS stream loop + signal handlers + lifecycle around
    ``CodexAppServerSession``.

    Not unit-tested as a whole — exercised end-to-end through real
    vicoa-server + real ``codex app-server``. The orchestrated pieces it
    composes (session, transport, spawn) are unit-tested in
    ``tests/test_codex_app_server.py``, ``test_codex_subprocess.py``, etc.
    """

    # Start-up model discovery + report, run in the background (see ``run``).
    # Class-level so a runner built without ``__init__`` (tests) has none.
    _models_task: Optional[asyncio.Task[None]] = None
    # Standby launch (``vicoa.standby``): codex is up before registration and
    # the first prompt arrives with the go line. It runs locally at once; its
    # display POST runs in the background and ``_route`` drops the row it
    # creates by the id the POST returns.
    _engine_preconnected: bool = False
    _adopted_prompt: Optional[str] = None
    _adopted_prompt_message_id: Optional[str] = None
    _prompt_post_task: Optional[asyncio.Task[None]] = None
    _thread_id_task: Optional[asyncio.Task[None]] = None
    _held_item: Optional[QueuedMessage] = None

    def __init__(
        self,
        *,
        vicoa_api_key: str,
        vicoa_base_url: str,
        session_id: str,
        cwd: str,
        agent_name: str,
        initial_prompt: Optional[str],
        thread_id: Optional[str],
        auth_method: str,
        codex_api_key: Optional[str],
        openai_api_key: Optional[str],
        codex_binary_command: Optional[List[str]] = None,
        model: Optional[str] = None,
        effort: Optional[str] = None,
        permission_mode: Optional[str] = None,
        unattended: bool = False,
        system_prompt: Optional[str] = None,
        is_resuming: bool = False,
    ) -> None:
        self.api_key = vicoa_api_key
        self.base_url = vicoa_base_url
        self.session_id = session_id
        self.cwd = cwd
        self.project_path = get_project_path(self.cwd)
        self.agent_name = agent_name
        self.initial_prompt = initial_prompt
        self.thread_id = thread_id
        # Reattaching an existing instance row. Registration would 409 on
        # anything that isn't a pre-allocated STARTING row, so resume
        # reopens the instance instead.
        self.is_resuming = is_resuming
        self.auth_method = auth_method
        self.codex_api_key = codex_api_key
        self.openai_api_key = openai_api_key
        self.codex_binary_command = codex_binary_command
        self.model = model
        self.effort = effort
        self.permission_mode = permission_mode
        self.unattended = unattended
        self.system_prompt = system_prompt

        self.running = True
        self.vicoa_client: Optional[AsyncVicoaClient] = None
        self.codex_subproc: Optional[CodexSubprocess] = None
        self.session: Optional[CodexAppServerSession] = None
        self._main_task: Optional[asyncio.Task[Any]] = None
        # WS client runs in its own thread (sync websocket lib); we bridge
        # its callback into the asyncio loop via run_coroutine_threadsafe.
        self._ws_client: Optional[SessionMessagesWsClient] = None
        self._ws_thread: Optional[threading.Thread] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._heartbeat: Optional[AsyncSessionHeartbeat] = None
        # Set once the instance row is known to exist (registered, or reopened
        # on resume). Gates every write that would otherwise create the row.
        self._registered = False
        # Serialized turn pipeline. ``_route`` enqueues user messages here and a
        # single long-lived consumer (``_consume_user_messages``) runs them one
        # turn at a time, coalescing any burst that piled up while a turn was
        # running into ONE follow-up turn. A single consumer (vs. the old
        # fire-and-forget ``create_task`` per message) removes both the
        # concurrent-turn race on the session's single turn slot and the risk of
        # a dropped task reference stranding a message. Mirrors claude_code's
        # ``run()`` + ``_wait_for_user_input`` loop.
        self._turn_queue: "asyncio.Queue[QueuedMessage]" = asyncio.Queue()
        self._run_with = RunWithInbox("codex")
        self._handoff = Handoff()
        self._handed_over = False
        self._consumer_task: Optional[asyncio.Task[None]] = None
        # Ids of queued user messages the user cancelled before this wrapper
        # picked them up. The cancel arrives as a ``message-update`` WS event
        # after the row was already enqueued on ``_turn_queue``, so it can only
        # be honored at drain time — ``_consume_user_messages`` drops any id in
        # this set. Mirrors claude_code's ``_cancelled_message_ids`` (ACP has the
        # same set). Without it a cancel only updates the DB/UI and codex still
        # runs the message. Every id added here is discarded at the next drain,
        # so it can't grow unbounded (a cancel is only broadcast while the row is
        # still queued, i.e. still waiting in ``_turn_queue``).
        self._cancelled_message_ids: set[str] = set()
        # Steer support (queue bar's Steer button). ``_pending_by_id`` mirrors
        # ``_turn_queue`` keyed by message id so a steer request can find the
        # message's content without draining the queue; entries are added at
        # enqueue and removed at drain. ``_steer_requested_ids`` holds requests
        # that arrived before their message was enqueued (both ride the same
        # WS, but ``_route`` awaits before it enqueues). ``_steer_in_flight``
        # maps an id to the outcome of its steer attempt so the consumer, on
        # draining, drops a message that was delivered mid-turn and keeps one
        # that was not — the future closes the window where a turn ends while
        # the steer RPC is still out.
        self._pending_by_id: Dict[str, tuple[str, tuple[AttachmentRef, ...]]] = {}
        self._steer_requested_ids: set[str] = set()
        self._steer_in_flight: Dict[str, "asyncio.Future[bool]"] = {}

    # ------------------------------------------------------------------
    # Setup helpers
    # ------------------------------------------------------------------

    def _install_signal_handlers(self) -> None:
        loop = asyncio.get_running_loop()

        def handle_term() -> None:
            logger.info("codex_native: received termination signal")
            self.running = False
            if self._main_task is not None and not self._main_task.done():
                self._main_task.cancel()

        for sig in (signal.SIGTERM, signal.SIGINT):
            try:
                loop.add_signal_handler(sig, handle_term)
            except NotImplementedError:
                # Windows: signal handlers are not available on the loop.
                pass

    def _build_codex_env(self) -> Dict[str, str]:
        env = dict(os.environ)
        if self.auth_method == "codex-api-key" and self.codex_api_key:
            env["CODEX_API_KEY"] = self.codex_api_key
            env.pop("OPENAI_API_KEY", None)
        elif self.auth_method == "openai-api-key" and self.openai_api_key:
            env["OPENAI_API_KEY"] = self.openai_api_key
            env.pop("CODEX_API_KEY", None)
        else:
            # chatgpt auth: trust user's ~/.codex/auth.json
            env.pop("CODEX_API_KEY", None)
            env.pop("OPENAI_API_KEY", None)
        return env

    # ------------------------------------------------------------------
    # Run loop
    # ------------------------------------------------------------------

    def _build_session_config(self) -> dict:
        """Snapshot of spawn-time config for the chat-header pill. See the
        same method on HeadlessClaudeRunner for the rationale on stripping
        None-valued keys."""
        sc = {
            "agent": "codex",
            "model": self.model,
            "reasoning_effort": self.effort,
            "permission_mode": self.permission_mode,
            **RUN_WITH_SUPPORT,
        }
        return {k: v for k, v in sc.items() if v is not None}

    async def run(self) -> int:
        self._main_task = asyncio.current_task()
        self._loop = asyncio.get_running_loop()
        self._install_signal_handlers()
        try:
            self.vicoa_client = AsyncVicoaClient(
                api_key=self.api_key, base_url=self.base_url
            )
            token = take_over_token()
            if token is None and take_standby_request() and not self.is_resuming:
                # codex up now; registration, which makes the session
                # visible, only once the launcher says go.
                await self._standby_bring_up()
            if token is not None:
                await self._take_over(token)
            elif self.is_resuming:
                # The row already exists; re-registering it returns 409. Reopen
                # it instead so the UI stops showing the session as stopped
                # while codex comes back up.
                logger.info("codex_native: resuming instance %s", self.session_id)
                try:
                    # AWAITING_INPUT, not ACTIVE: the agent is idle waiting for
                    # the user, and ACTIVE renders a "working" spinner for an
                    # agent that isn't doing anything.
                    await self.vicoa_client.update_agent_instance_status(
                        self.session_id, "AWAITING_INPUT"
                    )
                except Exception:
                    logger.warning(
                        "codex_native: failed to reopen instance on resume",
                        exc_info=True,
                    )
            else:
                # Bounded retry inside a fixed budget, idempotent by instance
                # id (integrations/utils/registration.py). A registration that
                # only succeeds after every caller has stopped waiting would
                # leave an orphan codex session burning the user's usage, so
                # the budget stays inside the daemon's and the app's windows
                # and a miss is fatal — run()'s error path exits the process.
                #
                # No ``name``: ``agent_name`` is the agent's display name, not
                # a session title. Sending it as one pinned every session to
                # "Codex" — the server only titles a session whose name is
                # unset — and overwrote a name the user picked at spawn.
                client = self.vicoa_client
                await register_with_retry(
                    lambda: client.register_agent_instance(
                        agent_type="codex",
                        agent_instance_id=self.session_id,
                        project=self.project_path,
                        home_dir=str(Path.home()),
                        session_config=self._build_session_config(),
                        timeout=int(REGISTRATION_ATTEMPT_TIMEOUT_SECONDS),
                    ),
                    log=logger,
                    label="codex_native",
                )
            # The row exists (registered, or reopened on resume). Tell the
            # daemon, which holds the spawn RPC until this lands.
            self._registered = True
            mark_session_registered(self.session_id)

            # Keep the session reading as alive while it sits idle awaiting
            # user input — see integrations/utils/heartbeat.py.
            self._heartbeat = AsyncSessionHeartbeat(
                agent_instance_id=self.session_id,
                vicoa_client=self.vicoa_client,
            )
            self._heartbeat.start()

            if not self._engine_preconnected:
                await self._start_codex(report=True)
            elif self._adopted_prompt or self._handoff.messages:
                # The first turn starts right away and sets the status itself;
                # an AWAITING_INPUT landing after it would show it idle.
                assert self.session is not None
                self._thread_id_task = asyncio.create_task(
                    self.session.persist_thread_id()
                )
            else:
                assert self.session is not None
                await self.session.report_started()

            # Discover the machine's real codex models (account/version
            # filtered, with the true default) via `model/list` and PATCH them
            # onto session_config with the permission modes, so the gear shows
            # the actual lists instead of static-catalog guesses. Only the gear
            # reads them, so it runs in the background rather than as a server
            # round trip in front of the first prompt; ``_patch_session_config``
            # waits for it.
            self._models_task = asyncio.create_task(self._report_choices_quietly())

            # Start the single turn consumer before the WS subscriber can
            # deliver anything, so no message races ahead of its drain. Held on
            # ``self`` so the loop keeps a strong reference (a bare create_task
            # can be garbage-collected mid-flight).
            self._consumer_task = asyncio.create_task(self._consume_user_messages())

            for body in self._handoff.messages:
                self._on_ws_user_message(body)
            self._start_ws_client()

            if self._adopted_prompt:
                self._feed_adopted_prompt(self._adopted_prompt)
            elif self.initial_prompt:
                # POST as a user message so the dashboard shows it in the
                # chat. Do NOT call deliver_user_message directly here —
                # vicoa-server broadcasts the POSTed row back to our WS
                # subscription (catch-up or live), which routes through
                # :py:meth:`_on_ws_user_message` -> :py:meth:`_route` ->
                # ``deliver_user_message``. Calling deliver directly would
                # cause two turn/start calls for the same input.
                #
                # Wait for the WS subscriber to finish its catch-up handshake
                # before POSTing, so the broadcast lands on an attached
                # subscription and the prompt is delivered in order. See the
                # codex_native catch-up race investigation 2026-06-06. The
                # wait is an optimisation, not the correctness guarantee —
                # ``mark_as_read=False`` below covers the timeout path.
                if self._ws_client is not None:
                    ready = await asyncio.to_thread(
                        self._ws_client.wait_until_ready, 10.0
                    )
                    if not ready:
                        logger.warning(
                            "codex_native: WS catch-up not ready after 10s; "
                            "POSTing initial prompt anyway"
                        )
                try:
                    # ``mark_as_read=False`` is load-bearing — see the long
                    # comment on the same POST in ``claude_code.initialize``.
                    # The default (True) points the server's
                    # ``last_read_message_id`` at this row, and the catch-up
                    # cursor fallback then excludes the prompt from its own
                    # recovery, hanging the session forever when the
                    # ``ready`` wait above timed out.
                    await self.vicoa_client.send_user_message(
                        agent_instance_id=self.session_id,
                        content=self.initial_prompt,
                        mark_as_read=False,
                    )
                except Exception:
                    logger.exception(
                        "codex_native: failed to POST initial prompt as user message"
                    )

            # Park until the stream loop or signal handler flips `running`
            # off. asyncio.sleep yields cooperatively so the stream task
            # gets scheduled.
            while self.running:
                await asyncio.sleep(1.0)
            return 0
        except (KeyboardInterrupt, asyncio.CancelledError):
            logger.info("codex_native: interrupted, shutting down")
            self.running = False
            return 0
        except StandbyDiscarded:
            # Never registered, so there is nothing to report or end.
            logger.info("codex_native: standby discarded; exiting without registering")
            self.running = False
            return 0
        except Exception as exc:
            logger.exception("codex_native: fatal error")
            if not self._registered:
                # The daemon reads stderr for the spawn error it reports.
                report_fatal_before_registration(exc)
            return 1
        finally:
            self.running = False
            # Stop the turn consumer so a parked ``deliver_user_message`` (e.g.
            # awaiting turn/completed) doesn't outlive the loop.
            if self._consumer_task is not None and not self._consumer_task.done():
                self._consumer_task.cancel()
                try:
                    await self._consumer_task
                except (asyncio.CancelledError, Exception):
                    pass
            for task in (
                self._models_task,
                self._prompt_post_task,
                self._thread_id_task,
            ):
                if task is not None and not task.done():
                    task.cancel()
                    try:
                        await task
                    except (asyncio.CancelledError, Exception):
                        pass
            # Stop heartbeating before end_session, so an in-flight beat can't
            # make a finished session look freshly alive.
            if self._heartbeat is not None:
                try:
                    await self._heartbeat.stop()
                except Exception:
                    logger.exception("codex_native: heartbeat stop failed")
            if self._ws_client is not None:
                try:
                    self._ws_client.stop()
                except Exception:
                    logger.exception("codex_native: WS client stop failed")
            if self._ws_thread is not None and self._ws_thread.is_alive():
                # Daemon thread: even if join times out, process exit kills it.
                self._ws_thread.join(timeout=5.0)
            if self.session is not None:
                try:
                    await self.session.aclose()
                except Exception:
                    logger.exception("session aclose failed")
            if self.codex_subproc is not None:
                try:
                    await self.codex_subproc.aclose()
                except Exception:
                    logger.exception("codex subprocess aclose failed")
            if self.vicoa_client is not None:
                # Only a row that exists gets closed: ending an unregistered
                # session is a wasted round-trip at a server that is already
                # struggling.
                if self._registered and not self._handed_over:
                    try:
                        await self.vicoa_client.end_session(self.session_id)
                    except Exception:
                        logger.exception("end_session failed")
                try:
                    await self.vicoa_client.close()
                except Exception:
                    pass
            if not self._handed_over:
                clear_session_registered(self.session_id)

    def _start_ws_client(self) -> None:
        """Spin up the session-scoped /ws subscriber on a background thread.

        Replaces the legacy SSE per-instance stream. ``SessionMessagesWsClient``
        handles hello, ``fetch_messages_request`` catch-up (so we don't need a
        separate ``get_pending_messages`` drain), live ``new-message``
        delivery, and reconnect-with-jitter. We bridge its sync callback into
        the asyncio loop via ``asyncio.run_coroutine_threadsafe``.
        """
        ws_url = os.environ.get("VICOA_WS_URL") or derive_ws_url(self.base_url)
        cli_version = os.environ.get("VICOA_CLI_VERSION")
        self._ws_client = SessionMessagesWsClient(
            ws_url=ws_url,
            api_key=self.api_key,
            instance_id=self.session_id,
            on_user_message=self._on_ws_user_message,
            cli_version=cli_version,
            on_message_update=self._on_ws_message_update,
            on_instance_update=self._on_ws_instance_update,
            started_sessions=StartedSessionWatcher(
                base_url=self.base_url,
                api_key=self.api_key,
                session_id=self.session_id,
            ),
        )
        self._ws_thread = threading.Thread(
            target=self._ws_thread_target,
            name=f"codex-native-ws-{self.session_id[:8]}",
            daemon=True,
        )
        self._ws_thread.start()
        logger.info("codex_native: WS subscriber connected to %s", ws_url)

    def _ws_thread_target(self) -> None:
        """Thread target that absorbs a fatal-auth AuthenticationError.

        Same rationale as ``InputRequestManager._ws_thread_target`` in the
        claude wrapper — PR #45's `_drop_vicoa_link` covers REST sites but
        not the WS thread's run(). A 4401 close raises AuthenticationError;
        without a wrap the thread dies with a traceback to stderr. Catch it
        here, log a clean one-liner, exit the thread silently.
        """
        client = self._ws_client
        if client is None:
            return
        try:
            client.run()
        except AuthenticationError as exc:
            logger.info("codex_native WS link closed: %s", exc)

    def _on_ws_instance_update(self, body: Dict[str, Any]) -> None:
        """WS-thread callback for instance row changes.

        Stops the runner when the session is archived/closed elsewhere, so the
        agent doesn't keep running in the background after archiving.
        """
        try:
            if not instance_update_requests_stop(body):
                return
            loop = self._loop
            if loop is None or loop.is_closed():
                return
            loop.call_soon_threadsafe(self._stop_from_instance_update)
        except Exception:
            logger.exception("codex_native: instance-update callback raised")

    def _stop_from_instance_update(self) -> None:
        logger.info("codex_native: session closed elsewhere; stopping runner")
        self.running = False
        # Block a racing in-flight turn from re-opening the row via _set_status.
        if self.session is not None:
            self.session.stopping = True
        task = self._main_task
        if task is not None and not task.done():
            task.cancel()

    def _on_ws_message_update(self, body: Dict[str, Any]) -> None:
        """WS-thread callback: remember user-cancelled queued messages.

        The backend stamps ``message_metadata.queue.status = "cancelled"`` and
        broadcasts it when the user removes a still-queued message. We record the
        id so :py:meth:`_consume_user_messages` drops it at drain time instead of
        delivering it as a turn. ``set.add`` is atomic under the GIL, so — unlike
        the routing callbacks — no loop hop is needed. Mirrors
        claude_code._on_ws_message_update.
        """
        try:
            md = body.get("message_metadata") or {}
            status = (md.get("queue") or {}).get("status")
            message_id = body.get("id")
            if status == "cancelled" and message_id:
                self._cancelled_message_ids.add(str(message_id))
                logger.info(
                    "codex_native: user cancelled queued message %s", message_id
                )
            elif status == "steer" and message_id:
                # Delivery touches the session, so hop onto the loop.
                loop = self._loop
                if loop is None or loop.is_closed():
                    return
                asyncio.run_coroutine_threadsafe(
                    self._steer_queued_message(str(message_id)), loop
                )
        except Exception:
            logger.exception("codex_native: message-update callback raised")

    def _on_ws_user_message(self, body: Dict[str, Any]) -> None:
        """WS-thread callback. Bridge to the asyncio loop and route.

        ``body`` shape matches the ``new-message`` payload: ``{id, content,
        sender_type, created_at, ...}``. We filter to USER-sender messages
        (the broadcast also includes AGENT echoes of our own posts) and
        schedule :py:meth:`_route` on the asyncio loop. Exceptions raised
        here would otherwise crash the WS reader thread silently — catch
        and log.
        """
        try:
            sender = (body.get("sender_type") or "").lower()
            content = body.get("content") or ""
            attachments = tuple(extract_attachment_refs(body.get("message_metadata")))
            logger.info(
                "codex_native: WS new-message sender=%s len=%d attachments=%d",
                sender,
                len(content),
                len(attachments),
            )
            if sender not in {"user", "human"} or (not content and not attachments):
                return
            loop = self._loop
            if loop is None or loop.is_closed():
                return
            message_id = body.get("id")
            self._run_with.note(message_id, body.get("message_metadata"))
            asyncio.run_coroutine_threadsafe(
                self._route(
                    content, attachments, str(message_id) if message_id else None
                ),
                loop,
            )
        except Exception:
            logger.exception("codex_native: WS callback raised")

    async def _route(
        self,
        content: str,
        attachments: "tuple[AttachmentRef, ...]" = (),
        message_id: Optional[str] = None,
    ) -> None:
        """Dispatch an inbound user message to the right path on the session.

        Order:
          1. AUQ ack / persist-only messages — silently swallowed (these
             are dashboard echoes of the user's structured AUQ answer).
          2. AUQ structured reply — resolve the AUQ registry; the in-flight
             ``_handle_user_input_request`` handler wakes up and replies to
             codex. Must be checked BEFORE control commands or new turns,
             since AUQ replies are JSON-wrapped control messages and would
             otherwise be misrouted.
          3. Control commands (``interrupt``) — call session.interrupt.
          4. ``/goal`` — carried out at once: it takes no turn, and pausing a
             goal must not wait for one.
          5. Everything else — ``session.deliver_user_message`` (which
             handles pending permission FIFO + new turns internally).
        """
        assert self.session is not None
        if await self._is_adopted_prompt_echo(content, message_id):
            # Our own adopted-prompt row: it already ran. Checked first, before
            # it could be read as a reply or a control command.
            return
        logger.info("codex_native: routing user message (%d chars)", len(content))
        if auq.is_persist_only_message(content):
            logger.info("codex_native: dropping persist-only AUQ ack")
            return
        if await self.session.maybe_route_auq_reply(content):
            logger.info("codex_native: routed AUQ reply to pending question")
            return
        parsed = control_command.parse_control_command(content)
        if parsed is not None:
            setting = parsed.get("setting")
            value = parsed.get("value")
            logger.info(
                "codex_native: control command setting=%s value=%s", setting, value
            )
            if setting == "interrupt":
                had_goal = self.session.goal_status == GOAL_ACTIVE
                interrupted = await self.session.interrupt()
                notice = "Interrupted · What should Codex do instead?"
                if had_goal and self.session.goal_status != GOAL_ACTIVE:
                    notice += "\n\nThe goal is paused; `/goal resume` continues it."
                await self._send_feedback_message(notice)
                # Posting the notice re-opened the row as ACTIVE.
                if not interrupted or not self.session.turn_open:
                    await self.session.mark_awaiting_input()
            elif setting == "model" and value:
                # CodexAppServerSession reads .model on every turn/start, so
                # mutating the field makes the next turn use the new model.
                # PATCH session_config so mobile pill confirms immediately.
                # Include `agent: "codex"` so a row that started with NULL
                # session_config gets a complete identity (mobile's
                # SessionConfig.fromJson defaults missing agent to "claude").
                self.session.model = value
                await self._patch_session_config(
                    {"agent": "codex", "model": value, "current_model": value}
                )
                await self._send_feedback_message(f"Model changed to {value}")
                await self._mark_awaiting_input_after_settings_change("model")
            elif setting == "effort" and value:
                self.session.effort = value
                await self._patch_session_config(
                    {"agent": "codex", "reasoning_effort": value}
                )
                await self._send_feedback_message(f"Effort changed to {value}")
                await self._mark_awaiting_input_after_settings_change("effort")
            elif setting == "permission_mode" and value:
                changed = self.session.change_permission_mode(value)
                mode = self.session.permission_mode
                await self._patch_session_config(
                    {"agent": "codex", "permission_mode": mode}
                )
                label = self.session.permissions.label(value)
                await self._send_feedback_message(
                    f"Permission mode changed to {label}"
                    if changed
                    else f"{label} isn't available in this Codex"
                )
                await self._mark_awaiting_input_after_settings_change("permission_mode")
            # Unknown settings (thinking, etc.) are claude-specific or
            # legacy. Silently ignore.
            if setting in ("model", "effort", "permission_mode") and value:
                await self.session.settings_changed()
            return
        command = self._command_in(content, attachments)
        if (
            command is not None
            and command.name == "goal"
            and not self._run_with.wants_other_agent(message_id)
        ):
            self._run_with.used_mid_turn(message_id)
            await self._mark_message_consumed(message_id)
            await self._run_command(command)
            return
        # A permission reply must resolve inline — the turn awaiting it is what
        # drains the queue, so enqueuing it behind that turn would deadlock the
        # single consumer. Clear its queued badge too (it was stamped queued if
        # it landed while the row was ACTIVE).
        answer = (
            Answer.NONE
            if has_session_header(content)
            else await self.session.take_answer(content)
        )
        if answer is Answer.TAKEN:
            logger.info("codex_native: resolved pending reply inline")
            self._run_with.used_mid_turn(message_id)
            await self._mark_message_consumed(message_id)
            return
        # Hand the message to the serialized consumer, which runs one turn at a
        # time and coalesces a burst the user sent while a turn was running into
        # a single follow-up turn. put_nowait never blocks (unbounded queue), so
        # the WS reader keeps flowing.
        logger.info("codex_native: enqueuing message for the turn consumer")
        if message_id:
            self._pending_by_id[message_id] = (content, attachments)
        self._turn_queue.put_nowait((content, attachments, message_id))
        if message_id and (
            message_id in self._steer_requested_ids
            or (answer is Answer.FOR_THIS_TURN and self.session.turn_open)
        ):
            # A Steer request can overtake its own message on the WS.
            self._steer_requested_ids.discard(message_id)
            await self._steer_queued_message(message_id)

    async def _steer_queued_message(self, message_id: str) -> None:
        """Deliver a queued message into the running turn (user pressed Steer).

        The backend flipped the row to ``queue.status=steer``; this is the
        delivery. On success the message is stamped consumed (``steered``) and
        the consumer drops it at the next drain. When codex would not take it
        (turn not steerable, or already over) the message stays queued and
        runs as the next turn — the row goes back to ``queued`` so the UI
        stops showing it as steering, unless there is no active turn at all,
        in which case the consumer is about to pick it up anyway.
        """
        assert self.session is not None
        if message_id in self._steer_in_flight:
            return
        pending = self._pending_by_id.get(message_id)
        if pending is None:
            # Not enqueued yet (request overtook the message) or already
            # drained into a turn. ``_route`` honors the former on enqueue;
            # the latter has nothing left to steer.
            self._steer_requested_ids.add(message_id)
            return
        content, attachments = pending
        outcome: "asyncio.Future[bool]" = asyncio.get_running_loop().create_future()
        self._steer_in_flight[message_id] = outcome
        steered = False
        try:
            if self._command_in(content, attachments) is None:
                steered = await self.session.steer(content, attachments)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("codex_native: steer failed")
        finally:
            outcome.set_result(steered)
        if steered:
            self._pending_by_id.pop(message_id, None)
            self._run_with.used_mid_turn(message_id)
            await self._mark_message_consumed(message_id, steered=True)
            return
        self._steer_in_flight.pop(message_id, None)
        if self.session.active_turn_id is None:
            # Turn already over: the consumer runs it next; nothing to undo.
            return
        await self._requeue_message(message_id)
        await self._send_feedback_message(
            "Couldn't steer the running turn — the message stays queued and runs next."
        )

    async def _requeue_message(self, message_id: str) -> None:
        """Put a steer-requested message back to ``queued`` in the UI."""
        if self.vicoa_client is None:
            return
        try:
            await self.vicoa_client.requeue_message(message_id)
        except Exception:
            logger.debug("codex_native: requeue_message failed", exc_info=True)

    @staticmethod
    def _command_in(
        content: str, attachments: "tuple[AttachmentRef, ...]"
    ) -> Optional[CodexCommand]:
        return None if attachments else parse_command(content)

    async def _run_command(self, command: CodexCommand) -> None:
        assert self.session is not None
        logger.info("codex_native: running /%s", command.name)
        if self._prompt_post_task is not None:
            # The command came with the go line: answer below its own row.
            await asyncio.wait([self._prompt_post_task])
        if command.name == "goal":
            answer = await self.session.run_goal_command(command.args)
            await self._send_feedback_message(answer)
            await self.session.settle_if_idle()
        elif self.session.active_turn_id is not None:
            # A turn codex started for its goal: these two would abort it.
            await self._send_feedback_message(
                f"`/{command.name}` can't run while Codex works on its goal. "
                "Stop it first."
            )
        elif command.name == "compact":
            await self.session.compact()
        else:
            await self.session.review(command.args)

    async def _next_batch(self) -> "list[QueuedMessage]":
        """Everything waiting, up to a message that needs a turn of its own: a
        slash command, or one that asks for another model or effort."""
        first = self._held_item
        self._held_item = None
        if first is None:
            first = await asyncio.wait_for(self._turn_queue.get(), timeout=5.0)
        batch = [first]
        if self._run_with.wants_other_agent(first[2]) or (
            self._command_in(first[0], first[1]) is not None
        ):
            return batch
        while True:
            try:
                item = self._turn_queue.get_nowait()
            except asyncio.QueueEmpty:
                return batch
            if self._command_in(
                item[0], item[1]
            ) is not None or self._run_with.starts_own_turn(item[2]):
                self._held_item = item
                return batch
            batch.append(item)

    @staticmethod
    def _coalesce_turn_batch(
        batch: "list[QueuedMessage]",
    ) -> "tuple[str, tuple[AttachmentRef, ...]]":
        """Merge a burst of queued user messages into one turn's input.

        Non-empty texts join on a blank line so the agent sees them as a single
        prompt; attachments concatenate in arrival order. Message ids are
        handled separately (consumed stamp), so they're dropped here.
        """
        text = "\n\n".join(content for content, _, _ in batch if content)
        attachments: "tuple[AttachmentRef, ...]" = tuple(
            att for _, atts, _ in batch for att in atts
        )
        return text, attachments

    async def _mark_message_consumed(
        self, message_id: Optional[str], *, steered: bool = False
    ) -> None:
        """Clear a message's ``message_metadata.queue`` badge in the UI.

        The backend stamps every message that arrives while the row is ACTIVE
        as "queued"; nothing else in this wrapper clears it, so without this the
        web/app pins the message in its queued bar forever even after the agent
        has answered it. Best-effort — a failed stamp must never abort the turn.
        ``steered`` records a mid-turn delivery (see ``_steer_queued_message``).
        """
        if not message_id or self.vicoa_client is None:
            return
        try:
            await self.vicoa_client.mark_message_consumed(message_id, steered=steered)
        except Exception:
            logger.debug("codex_native: mark_message_consumed failed", exc_info=True)

    async def _consume_user_messages(self) -> None:
        """Single consumer: run queued user messages one turn at a time.

        Blocks on the next message, then drains everything else already waiting
        (non-blocking) and coalesces the batch into ONE turn — so a burst the
        user sent while a turn was running runs together, not one turn each. A
        slash command (``codex/commands.py``) runs on its own.
        The bounded ``wait_for`` lets the loop notice ``running`` flipping off
        during shutdown. Mirrors claude_code's ``_wait_for_user_input`` drain.
        """
        assert self.session is not None
        while self.running:
            try:
                batch = await self._next_batch()
            except asyncio.TimeoutError:
                continue
            # Drop messages the user cancelled while the prior turn ran. The
            # cancel arrived as a message-update after the row was enqueued, so
            # this drain is the first point we can honor it. A cancelled message
            # is not consumed, so it's dropped before the consumed stamp below.
            kept = []
            for item in batch:
                message_id = item[2]
                if message_id:
                    self._pending_by_id.pop(message_id, None)
                if message_id and message_id in self._cancelled_message_ids:
                    self._cancelled_message_ids.discard(message_id)
                    self._run_with.drop(message_id)
                    logger.info(
                        "codex_native: dropping cancelled queued message %s",
                        message_id,
                    )
                    continue
                # A message the user steered was delivered mid-turn already.
                # Its attempt may still be out (the turn ended under it), so
                # wait for the outcome rather than guessing.
                outcome = (
                    self._steer_in_flight.pop(message_id, None) if message_id else None
                )
                if outcome is not None and await outcome:
                    logger.info(
                        "codex_native: dropping steered message %s at drain",
                        message_id,
                    )
                    continue
                kept.append(item)
            if not kept:
                continue
            first_id = kept[0][2]
            if first_id and self._run_with.wants_other_agent(first_id):
                self._run_with.drop(first_id)
                if await self._hand_over(first_id):
                    return
                continue
            # Clear each message's queued badge as we pick the batch up — the
            # turn is starting, so it's no longer "queued". Mirrors the ACP /
            # claude_code consumed stamp.
            for _content, _att, message_id in kept:
                await self._mark_message_consumed(message_id)
            text, attachments = self._coalesce_turn_batch(kept)
            command = self._command_in(text, attachments)
            run_with = self._run_with.take_for_turn(first_id)
            if run_with is not None:
                await self._apply_run_with(run_with)
            if self.session.needs_sign_in and not await self._restart_codex():
                continue
            try:
                if command is not None:
                    await self._run_command(command)
                else:
                    await self.session.deliver_user_message(
                        self._handoff.prepend_history(text), attachments
                    )
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("codex_native: turn processing failed")

    async def _apply_run_with(self, run_with: RunWith) -> None:
        assert self.session is not None
        changed: Dict[str, Any] = {}
        if run_with.model:
            self.session.model = run_with.model
            changed.update(model=run_with.model, current_model=run_with.model)
        if run_with.effort:
            self.session.effort = changed["reasoning_effort"] = run_with.effort
        await self._patch_session_config({"agent": "codex", **changed})
        await self.session.settings_changed()

    async def _start_codex(self, *, report: bool) -> None:
        """Spawn ``codex app-server`` and open (or resume) the thread."""
        self.codex_subproc = await spawn_codex_app_server(
            command=self.codex_binary_command,
            cwd=self.cwd,
            env=self._build_codex_env(),
        )
        self.session = CodexAppServerSession(
            vicoa_client=self.vicoa_client,
            instance_id=self.session_id,
            cwd=self.cwd,
            transport=self.codex_subproc.transport,
            thread_id=self.thread_id,
            agent_type="codex",
            model=self.model,
            effort=self.effort,
            permission_mode=self.permission_mode,
            unattended=self.unattended,
            system_prompt=self.system_prompt,
        )
        await self.session.start(report=report)

    async def _restart_codex(self) -> bool:
        old = self.session
        assert old is not None
        logger.info("codex_native: restarting codex to read the sign-in again")
        await old.aclose()
        if self.codex_subproc is not None:
            await self.codex_subproc.aclose()
        self.thread_id = old.thread_id
        self.model, self.effort = old.model, old.effort
        self.permission_mode = old.permission_mode
        try:
            await self._start_codex(report=True)
        except (CodexRequestError, OSError, RuntimeError, TimeoutError) as exc:
            logger.warning("codex_native: codex didn't restart", exc_info=True)
            old.needs_sign_in = True
            self.session = old
            await self._send_feedback_message(
                f"⚠️ **Codex couldn't restart:** {exc}\n\nSend the message again to retry."
            )
            await old.mark_awaiting_input()
            return False
        return True

    async def _take_over(self, token: str) -> None:
        assert self.vicoa_client is not None
        own_thread = self.thread_id
        await self._start_codex(report=False)
        self._engine_preconnected = True
        assert self.session is not None
        remembers = own_thread is not None and self.session.resumed
        if not remembers:
            await self.session.adopt()
        self._handoff = await take_over(
            self.vicoa_client,
            self.session_id,
            token,
            agent_type="codex",
            session_config=self._build_session_config(),
            remembers=remembers,
        )

    async def _hand_over(self, message_id: str) -> bool:
        assert self.vicoa_client is not None and self.session is not None
        while self.session.turn_open and self.running:
            # A turn codex started for its goal.
            await asyncio.sleep(1.0)
        self._handed_over = await hand_over(
            self.vicoa_client, self.session_id, message_id
        )
        if self._handed_over:
            logger.info("codex_native: another agent has the session; exiting")
            self.running = False
        return self._handed_over

    async def _standby_bring_up(self) -> None:
        """Bring codex up, then wait for the go line (``vicoa.standby``).

        Nothing the user can see happens here: no registration, no server
        write, no WS. A discard raises ``StandbyDiscarded`` before any session
        row exists.
        """
        logger.info("codex_native: standby: starting codex app-server")
        await self._start_codex(report=False)
        self._engine_preconnected = True
        logger.info("codex_native: standby ready; waiting for go")
        go = await read_go_async()
        if go is None:
            raise StandbyDiscarded()
        prompt = go.get("prompt")
        if isinstance(prompt, str) and prompt.strip():
            self._adopted_prompt = prompt
        assert self.session is not None
        await self.session.adopt()
        logger.info("codex_native: standby adopted")

    def _feed_adopted_prompt(self, prompt: str) -> None:
        """Start turn 1 from the prompt that came with the go and show it in
        chat from the background.

        The row the POST creates still reaches ``_route`` (the live broadcast
        and any catch-up replay), so ``_route`` drops it by the id the POST
        returns. Agent messages wait for the POST (``hold_agent_posts_until``)
        so no reply is filed above the prompt.
        """
        assert self.session is not None
        self._adopted_prompt = prompt
        self._prompt_post_task = asyncio.create_task(self._post_adopted_prompt(prompt))
        self.session.hold_agent_posts_until(self._prompt_post_task)
        self._turn_queue.put_nowait((prompt, (), None))

    async def _post_adopted_prompt(self, prompt: str) -> None:
        if self.vicoa_client is None:
            return
        try:
            # ``mark_as_read=False`` for the reason given at the cold-path POST.
            response = await self.vicoa_client.send_user_message(
                agent_instance_id=self.session_id,
                content=prompt,
                mark_as_read=False,
            )
            message_id = response.get("message_id") if response else None
            if isinstance(message_id, str) and message_id:
                self._adopted_prompt_message_id = message_id
        except asyncio.CancelledError:
            raise
        except Exception:
            # No row means no echo to drop; the turn already ran locally.
            logger.exception("codex_native: failed to POST the adopted standby prompt")

    async def _is_adopted_prompt_echo(
        self, content: str, message_id: Optional[str]
    ) -> bool:
        """True for the row our own adopted-prompt POST created (by id only;
        content just says whether to wait for an in-flight POST's id)."""
        task = self._prompt_post_task
        if (
            task is not None
            and not task.done()
            and self._adopted_prompt is not None
            and content.strip() == self._adopted_prompt.strip()
        ):
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                if not task.cancelled():
                    raise  # this route was cancelled, not the POST
        return message_id is not None and message_id == self._adopted_prompt_message_id

    async def _report_choices_quietly(self) -> None:
        if self.session is None:
            return
        try:
            await self._report_permission_modes(self.session)
            await self.session.discover_and_report_models()
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning(
                "codex_native: reporting models and permissions failed (non-fatal)",
                exc_info=True,
            )

    async def _report_permission_modes(self, session: CodexAppServerSession) -> None:
        """Kept apart from the models: the server files what comes with them
        under the machine, and these are the choices of this one folder."""
        assert self.vicoa_client is not None
        running = session.permission_mode
        modes = session.permissions.entries
        if modes:
            await self.vicoa_client.patch_agent_instance(
                self.session_id,
                session_config={
                    "agent": "codex",
                    "permission_mode": running,
                    "available_modes": modes,
                },
            )
        asked = self.permission_mode
        if asked and not session.permissions.offers(asked):
            label = session.permissions.label
            await self._send_feedback_message(
                f"{label(asked)} isn't available in this Codex, so this session "
                f"runs as {label(running or asked)}"
            )
            await session.settle_if_idle()

    async def _await_models_report(self) -> None:
        """Let the start-up model report land first: it carries
        ``current_model``, so arriving after a mid-session model change would
        put the gear back on the old model."""
        task = self._models_task
        if task is None or task.done():
            return
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            if not task.cancelled():
                raise  # we were cancelled, not the report

    async def _patch_session_config(self, delta: dict) -> None:
        """Best-effort PATCH so the mobile gear pill reflects mid-session
        model / effort / permission_mode changes. Fire-and-forget; the next
        successful PATCH overwrites any stale partial state."""
        if self.vicoa_client is None:
            return
        await self._await_models_report()
        try:
            await self.vicoa_client.patch_agent_instance(
                self.session_id, session_config=delta
            )
            logger.info("codex_native: PATCH session_config %s", delta)
        except Exception:
            logger.warning(
                "codex_native: PATCH session_config failed (non-fatal)",
                exc_info=True,
            )

    async def _send_feedback_message(self, content: str) -> None:
        """POST a short agent-side message confirming the change to the
        chat surface. Mirrors HeadlessClaudeRunner._send_feedback_message
        (claude_code.py:965) — without it, the gear-pill toggle is silent
        in the chat and the user can't tell whether it took effect."""
        if self.vicoa_client is None:
            return
        try:
            await self.vicoa_client.send_message(
                content=content,
                agent_type=self.agent_name,
                agent_instance_id=self.session_id,
                requires_user_input=False,
            )
            logger.info("codex_native: sent feedback message: %s", content)
        except Exception:
            logger.warning(
                "codex_native: send feedback failed (non-fatal)", exc_info=True
            )

    async def _mark_awaiting_input_after_settings_change(self, setting: str) -> None:
        """Flip the agent_instance status to AWAITING_INPUT after a successful
        gear-pill change. The change fires while the session is idle, but the
        feedback POST itself transiently bumps the row to ACTIVE — this is the
        explicit "settle on AWAITING_INPUT" step so the mobile pill stops
        showing the stale active badge. Mirrors HeadlessClaudeRunner's
        helper of the same name (claude_code.py:939)."""
        if self.vicoa_client is None:
            return
        try:
            await self.vicoa_client.update_agent_instance_status(
                self.session_id, "AWAITING_INPUT"
            )
        except Exception as exc:
            logger.warning(
                "codex_native: failed to set status=AWAITING_INPUT after %s change: %s",
                setting,
                exc,
            )


def _effort_id(value: str) -> str:
    """argparse type for an effort: any plain token (``EFFORT_ID_RE``).

    Not a fixed list: Codex adds efforts per model (``max``, ``ultra``) faster
    than Vicoa ships, and the value reaches ``-c model_reasoning_effort=``, so
    only its shape needs checking here.
    """
    if not is_valid_effort_id(value):
        raise argparse.ArgumentTypeError(f"invalid reasoning effort: {value!r}")
    return value


def _permission_mode(value: str) -> str:
    if not is_codex_mode(value):
        raise argparse.ArgumentTypeError(f"invalid permission mode: {value!r}")
    return value


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Headless native codex app-server integration for Vicoa.",
    )
    parser.add_argument("--api-key", default=os.environ.get("VICOA_API_KEY"))
    parser.add_argument(
        "--base-url",
        default=os.environ.get("VICOA_BASE_URL")
        or os.environ.get("VICOA_API_URL")
        or "https://agents.vicoa.ai",
    )
    parser.add_argument("--project-path", default=os.getcwd())
    parser.add_argument("--name", default=os.environ.get("VICOA_AGENT_TYPE", "Codex"))
    parser.add_argument(
        "--session-id", default=os.environ.get("VICOA_AGENT_INSTANCE_ID")
    )
    parser.add_argument(
        "--codex-thread-id",
        default=None,
        help=(
            "Codex's own prior thread id, restored via thread/resume so the "
            "conversation continues. Falls back to a fresh thread when codex "
            "no longer knows it."
        ),
    )
    parser.add_argument(
        "--resume",
        default=None,
        help=(
            "Reattach to an existing Vicoa agent instance by id (skips "
            "registration, which would 409). Does NOT restore the "
            "conversation -- pass --codex-thread-id for that."
        ),
    )
    parser.add_argument(
        "--auth-method",
        choices=["chatgpt", "codex-api-key", "openai-api-key"],
        default=None,
    )
    parser.add_argument("--codex-api-key", default=None)
    parser.add_argument("--openai-api-key", default=None)
    parser.add_argument("--prompt", default=None)
    parser.add_argument(
        "--system-prompt",
        dest="system_prompt",
        default=None,
        help="Custom instructions, sent as codex `developer_instructions`",
    )
    parser.add_argument(
        "--model",
        default=None,
        help="Codex model id (e.g. gpt-5). Default codex pick is gpt-5-codex, "
        "which is rejected on ChatGPT auth — pass an explicit model.",
    )
    parser.add_argument(
        "--reasoning-effort",
        default=None,
        type=_effort_id,
        help="ReasoningEffort override forwarded to turn/start as `effort`. Any "
        "effort the model lists (model/list); codex itself refuses one it doesn't.",
    )
    parser.add_argument(
        "--permission-mode",
        default=None,
        type=_permission_mode,
        help="A mode id from protocol/codex_modes.py. One this codex doesn't "
        "offer runs as Ask for approval.",
    )
    parser.add_argument(
        "--unattended",
        action="store_true",
        help="Nobody is there to approve: the default mode lets codex review "
        "its own requests.",
    )
    parser.add_argument(
        "--codex-binary",
        default=os.environ.get("VICOA_CODEX_BINARY"),
        help="Path to the `codex` binary (defaults to PATH lookup)",
    )
    # codex_acp.py exposes --codex-acp-command; ignore it here so the daemon's
    # current spawn-command builder doesn't break when it passes the flag
    # under the native-codex feature flag.
    parser.add_argument("--codex-acp-command", default=None, help=argparse.SUPPRESS)
    parser.add_argument(
        "--debug",
        action="store_true",
        default=os.environ.get("VICOA_DEBUG", "").strip().lower()
        in {"1", "true", "yes", "on"},
    )
    args = parser.parse_args()

    if not args.api_key:
        logger.error("Vicoa API key required: pass --api-key or set VICOA_API_KEY")
        return 1

    session_id = args.resume or args.session_id or str(uuid.uuid4())
    setup_logging(session_id, debug=args.debug)
    final_codex_api_key = args.codex_api_key or os.environ.get("CODEX_API_KEY")
    final_openai_api_key = (
        args.openai_api_key
        or os.environ.get("OPENAI_API_KEY")
        or read_codex_auth_openai_key()
    )
    auth_method = args.auth_method or (
        "codex-api-key"
        if final_codex_api_key
        else ("openai-api-key" if final_openai_api_key else "chatgpt")
    )

    # Compose `-c key=value` overrides for the codex binary command. Not the
    # permissions: codex can't tell an override from the user's own config.toml,
    # so a mode set here would be what "Custom (config.toml)" goes back to.
    codex_overrides: List[str] = []
    if args.model:
        codex_overrides.extend(["-c", f"model={args.model}"])
    if args.reasoning_effort:
        codex_overrides.extend(
            ["-c", f"model_reasoning_effort={args.reasoning_effort}"]
        )
    for name, value in codex_shell_env(os.environ).items():
        codex_overrides.extend(
            ["-c", f"shell_environment_policy.set.{name}={json.dumps(value)}"]
        )

    binary_command: Optional[List[str]] = None
    if args.codex_binary:
        binary_command = [args.codex_binary, "app-server", *codex_overrides]
    elif codex_overrides:
        # Resolve PATH lookup here so we can append overrides even without
        # an explicit --codex-binary. spawn_codex_app_server's None default
        # also resolves codex, but it can't accept extra args alongside.
        codex_binary = shutil.which("codex")
        if codex_binary:
            binary_command = [codex_binary, "app-server", *codex_overrides]

    runner = CodexNativeRunner(
        vicoa_api_key=args.api_key,
        vicoa_base_url=args.base_url,
        session_id=session_id,
        cwd=args.project_path,
        agent_name=args.name,
        initial_prompt=args.prompt,
        thread_id=args.codex_thread_id,
        is_resuming=bool(args.resume),
        auth_method=auth_method,
        codex_api_key=final_codex_api_key,
        openai_api_key=final_openai_api_key,
        codex_binary_command=binary_command,
        model=args.model,
        effort=args.reasoning_effort,
        permission_mode=args.permission_mode,
        unattended=args.unattended,
        system_prompt=args.system_prompt,
    )

    logger.info(
        "codex_native: starting session=%s cwd=%s", session_id, args.project_path
    )

    try:
        return asyncio.run(runner.run())
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
