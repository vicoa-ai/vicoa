"""Has agents go through their chats for their memory (`servers/memory_tidy_up.py`):
looks for what is due every now and then, and at once after a new chat."""

import asyncio
import logging
from uuid import UUID

from protocol.agent_ask import ASK_METHOD, BUSY
from servers.memory_tidy_up import (
    AnswerRefused,
    TidyUp,
    claim_due_blocking,
    put_off_blocking,
    save_blocking,
)
from shared.config import settings
from shared.websocket.rpc import RpcError, rpc_router, timeout_for

logger = logging.getLogger(__name__)

SWEEP_INTERVAL = 120.0


class MemoryTidyUps:
    def __init__(self) -> None:
        self._loop_task: asyncio.Task | None = None
        self._wake = asyncio.Event()
        #: One at a time on each computer.
        self._running: dict[UUID, asyncio.Task] = {}

    async def start(self) -> None:
        # As for the automations: only this process reaches the daemons.
        if not settings.enable_websocket or self._loop_task is not None:
            return
        self._loop_task = asyncio.create_task(self._run())
        logger.info("memory tidy-ups started (sweep=%.0fs)", SWEEP_INTERVAL)

    async def stop(self) -> None:
        tasks = [t for t in (self._loop_task, *self._running.values()) if t]
        self._loop_task = None
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    def wake(self) -> None:
        """Something may be due now."""
        self._wake.set()

    async def _run(self) -> None:
        while True:
            self._wake.clear()
            try:
                await self.start_due()
            except Exception:  # one bad sweep must not kill the loop
                logger.exception("memory tidy-up sweep failed")
            try:
                await asyncio.wait_for(self._wake.wait(), SWEEP_INTERVAL)
            except (TimeoutError, asyncio.TimeoutError):
                continue

    async def start_due(self) -> None:
        free = {
            UUID(machine_id) for machine_id in rpc_router.machines_serving(ASK_METHOD)
        } - self._running.keys()
        if not free:
            return
        for tidy_up in await asyncio.to_thread(claim_due_blocking, free):
            task = asyncio.create_task(self._go_through(tidy_up))
            self._running[tidy_up.machine_id] = task

    async def _go_through(self, tidy_up: TidyUp) -> None:
        try:
            if await self._ask_and_save(tidy_up):
                # There may be more of it, or another one for this computer.
                self.wake()
        except Exception:  # the claim runs out, and it is tried again then
            logger.exception("memory tidy-up of %s failed", tidy_up.session_id)
        finally:
            self._running.pop(tidy_up.machine_id, None)

    async def _ask_and_save(self, tidy_up: TidyUp) -> bool:
        try:
            result = await rpc_router.call(
                str(tidy_up.user_id),
                str(tidy_up.machine_id),
                ASK_METHOD,
                {
                    "agent": tidy_up.agent,
                    "model": tidy_up.model,
                    "prompt": tidy_up.prompt,
                },
                timeout=timeout_for(ASK_METHOD),
                grace=0,
            )
        except RpcError as exc:
            logger.info("memory tidy-up of %s: %s", tidy_up.session_id, exc.code)
            failed = exc.code == "timeout"
            await asyncio.to_thread(put_off_blocking, tidy_up, failed=failed)
            return False
        text = result.get("text")
        try:
            if not isinstance(text, str):
                raise AnswerRefused(result.get("error") or "no answer")
            await asyncio.to_thread(save_blocking, tidy_up, text)
        except AnswerRefused as exc:
            logger.info("memory tidy-up of %s refused: %s", tidy_up.session_id, exc)
            failed = result.get("error_code") != BUSY
            await asyncio.to_thread(put_off_blocking, tidy_up, failed=failed)
            return False
        return True


memory_tidy_ups = MemoryTidyUps()
