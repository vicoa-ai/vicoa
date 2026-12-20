"""Session heartbeat for headless agent wrappers.

Headless wrappers (ACP, claude_code, codex_native) historically never
heartbeat. ``agent_instances.last_heartbeat_at`` only advanced as a side
effect of the agent posting a message (``create_agent_message`` stamps it),
so an idle-but-healthy session awaiting user input looked indistinguishable
from a dead one after a couple of minutes.

That is the wrong signal to hang a liveness indicator on: the sessions most
likely to be idle are exactly the ones waiting for the user to reply. This
module gives headless wrappers the same 30s timer the interactive wrappers
already run, so a stale ``last_heartbeat_at`` genuinely means "gone".

Interactive wrappers have their own equivalent implementations
(``cli_wrappers/claude_code/monitoring/heartbeat.py`` and the inline loop in
``vicoa/agents/codex.py``); folding those onto this module is a worthwhile
follow-up but is deliberately out of scope here.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import random
import threading
from typing import Any, Callable, Dict, Optional

DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 30.0
# Bounds on a server-suggested cadence, so a bad value can neither hammer the
# server nor silence a session for longer than the liveness thresholds allow.
MIN_HEARTBEAT_INTERVAL_SECONDS = 5.0
MAX_HEARTBEAT_INTERVAL_SECONDS = 600.0

logger = logging.getLogger(__name__)


def next_interval_from_response(payload: object, fallback: float) -> float:
    """The cadence the server asked for, or ``fallback``.

    The heartbeat endpoints answer with ``next_interval_seconds``: a server
    that can see this session's WebSocket tells it to tick rarely (the socket
    is the liveness signal — servers/presence.py); one that can't, or an older
    server that doesn't send the field, keeps the 30s fallback. Clamped so a
    bad value can't hurt either side.
    """
    if not isinstance(payload, dict):
        return fallback
    raw = payload.get("next_interval_seconds")
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return fallback
    return min(
        max(float(raw), MIN_HEARTBEAT_INTERVAL_SECONDS),
        MAX_HEARTBEAT_INTERVAL_SECONDS,
    )


class SessionHeartbeat:
    """Periodically POST a session heartbeat on a background daemon thread.

    Failures are logged and swallowed — a heartbeat problem must never take
    down the agent session it is describing.
    """

    def __init__(
        self,
        agent_instance_id: str,
        base_url: str,
        http_session: Any,
        interval: float = DEFAULT_HEARTBEAT_INTERVAL_SECONDS,
        log_func: Optional[Callable[[str], None]] = None,
        instance_metadata: Optional[Dict[str, Any]] = None,
    ):
        """
        Args:
            agent_instance_id: Instance to heartbeat. Must be the *post*
                registration id — registration can hand back a different one.
            base_url: Vicoa API base URL.
            http_session: A ``requests``-style session (``VicoaClient.session``),
                already carrying auth headers.
            interval: Seconds between heartbeats.
            log_func: Optional logger.
            instance_metadata: Keys this running wrapper stamps onto the
                session's ``instance_metadata``, retried each beat until it lands.
        """
        self.agent_instance_id = agent_instance_id
        self.base_url = base_url
        self.http_session = http_session
        self.interval = max(float(interval), 5.0)
        self.log = log_func or (lambda msg: None)
        self._unsent_metadata = instance_metadata

        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

    @property
    def url(self) -> str:
        return (
            self.base_url.rstrip("/")
            + f"/api/v1/agents/instances/{self.agent_instance_id}/heartbeat"
        )

    def start(self) -> None:
        """Start the heartbeat thread. Idempotent."""
        if self._thread is not None:
            return
        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._loop, name="vicoa-session-heartbeat", daemon=True
        )
        self._thread.start()
        self.log(f"[INFO] Started session heartbeat ({self.interval:.0f}s)")

    def stop(self) -> None:
        """Signal the heartbeat thread to stop. Does not block on join."""
        self._stop_event.set()
        self._thread = None

    def _loop(self) -> None:
        # Stagger startup so a machine relaunching many sessions at once
        # doesn't emit a synchronized burst of writes.
        if self._stop_event.wait(random.uniform(0, 2.0)):
            return

        while not self._stop_event.is_set():
            interval = self.interval
            self._stamp_metadata()
            try:
                resp = self.http_session.post(self.url, timeout=10)
                # 404 is expected in the window before the instance row exists.
                if resp.status_code >= 400 and resp.status_code != 404:
                    self.log(f"[WARN] Heartbeat failed {resp.status_code}")
                elif resp.status_code < 400:
                    try:
                        interval = next_interval_from_response(resp.json(), interval)
                    except ValueError:
                        pass
            except Exception as exc:
                self.log(f"[WARN] Heartbeat error: {exc}")

            # Jitter each interval so concurrent sessions stay spread out.
            delay = interval + random.uniform(-2.0, 2.0)
            self._stop_event.wait(max(delay, MIN_HEARTBEAT_INTERVAL_SECONDS))

    def _stamp_metadata(self) -> None:
        metadata = self._unsent_metadata
        if not metadata:
            return
        url = (
            self.base_url.rstrip("/")
            + f"/api/v1/agent-instances/{self.agent_instance_id}"
        )
        try:
            resp = self.http_session.patch(
                url, json={"instance_metadata": metadata}, timeout=10
            )
        except Exception as exc:
            self.log(f"[WARN] Couldn't stamp instance metadata: {exc}")
            return
        if resp.status_code < 400:
            self._unsent_metadata = None

    def __enter__(self) -> "SessionHeartbeat":
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
        self.stop()
        return False


class AsyncSessionHeartbeat:
    """asyncio-native counterpart of :class:`SessionHeartbeat`.

    For wrappers built on ``AsyncVicoaClient`` (claude_code, codex_native),
    where a thread + ``requests`` session would mean a second HTTP stack.
    """

    def __init__(
        self,
        agent_instance_id: str,
        vicoa_client: Any,
        interval: float = DEFAULT_HEARTBEAT_INTERVAL_SECONDS,
        instance_metadata: Optional[Dict[str, Any]] = None,
    ):
        """
        Args:
            agent_instance_id: Instance to heartbeat.
            vicoa_client: An ``AsyncVicoaClient`` (uses ``heartbeat_instance``).
            interval: Seconds between heartbeats.
            instance_metadata: As for :class:`SessionHeartbeat`.
        """
        self.agent_instance_id = agent_instance_id
        self.vicoa_client = vicoa_client
        self.interval = max(float(interval), 5.0)
        self._task: Optional[asyncio.Task] = None
        self._unsent_metadata = instance_metadata

    def start(self) -> None:
        """Schedule the heartbeat task on the running loop. Idempotent."""
        if self._task is not None and not self._task.done():
            return
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        """Cancel the heartbeat task and await its teardown."""
        task, self._task = self._task, None
        if task is None or task.done():
            return
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task

    async def _loop(self) -> None:
        # Stagger startup so a machine relaunching many sessions at once
        # doesn't emit a synchronized burst of writes.
        await asyncio.sleep(random.uniform(0, 2.0))

        while True:
            interval = self.interval
            await self._stamp_metadata()
            try:
                payload = await self.vicoa_client.heartbeat_instance(
                    self.agent_instance_id
                )
                interval = next_interval_from_response(payload, interval)
            except asyncio.CancelledError:
                raise
            except Exception:
                # A heartbeat failure must never take down the session it
                # describes; the next tick retries.
                logger.debug("session heartbeat failed", exc_info=True)

            # Jitter each interval so concurrent sessions stay spread out.
            await asyncio.sleep(
                max(
                    interval + random.uniform(-2.0, 2.0), MIN_HEARTBEAT_INTERVAL_SECONDS
                )
            )

    async def _stamp_metadata(self) -> None:
        metadata = self._unsent_metadata
        if not metadata:
            return
        try:
            await self.vicoa_client.patch_agent_instance(
                self.agent_instance_id, instance_metadata=metadata
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            # Retried on the next beat, like the heartbeat itself.
            logger.debug("couldn't stamp instance metadata", exc_info=True)
            return
        self._unsent_metadata = None
