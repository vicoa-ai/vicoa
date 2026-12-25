"""A Codex sub-agent runs in a thread of its own, and its items arrive on the
same connection as the main thread's."""

from __future__ import annotations

from typing import Any, Dict, NamedTuple, Optional

from integrations.headless.subagent import build_metadata


class _Label(NamedTuple):
    name: str = "agent"
    description: str = ""


class CodexSubAgents:
    def __init__(self) -> None:
        self._label_by_thread_id: Dict[str, _Label] = {}

    def observe(self, item: Dict[str, Any]) -> None:
        """Codex has two multi-agent modes: one announces a spawn with the prompt
        and no name, the other with a path such as ``/root/lister``."""
        item_type = item.get("type")
        if item_type == "collabAgentToolCall" and item.get("tool") == "spawnAgent":
            prompt_lines = (item.get("prompt") or "").strip().splitlines()
            description = prompt_lines[0] if prompt_lines else ""
            for thread_id in item.get("receiverThreadIds") or []:
                self._label_by_thread_id[thread_id] = _Label(description=description)
        elif item_type == "subAgentActivity":
            name = (item.get("agentPath") or "").rsplit("/", 1)[-1]
            thread_id = item.get("agentThreadId")
            if name and thread_id:
                self._label_by_thread_id[thread_id] = _Label(name)

    def metadata(
        self, thread_id: str, turn_id: Optional[str], item: Dict[str, Any]
    ) -> Dict[str, Any]:
        """Grouped by turn, not by thread: work given later would otherwise join a
        group further up the chat."""
        label = self._label_by_thread_id.get(thread_id, _Label())
        is_report = (
            item.get("type") == "agentMessage" and item.get("phase") == "final_answer"
        )
        return build_metadata(
            turn_id or thread_id,
            label.name,
            label.description,
            role="result" if is_report else "step",
            status="completed" if is_report else None,
        )
