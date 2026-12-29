"""How codex is started, and what its thread is opened with.

Codex refuses to start over a ``-c`` key it doesn't know, and which ones it knows
changes between releases, so everything goes with the thread.
"""

from __future__ import annotations

import sys
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

import pytest
from test_codex_commands import THREAD, _with_session

from integrations.headless import codex_native

_SHELL_ENV = {"ZDOTDIR": '/a b/"c"'}
_SHELL_CONFIG = {"shell_environment_policy.set.ZDOTDIR": '/a b/"c"'}


class _Runner:
    options: Dict[str, Any] = {}

    def __init__(self, **options: Any) -> None:
        _Runner.options = options

    async def run(self) -> int:
        return 0


@pytest.mark.parametrize(
    ("binary", "command"),
    [([], None), (["--codex-binary", "/bin/codex"], ["/bin/codex", "app-server"])],
)
def test_the_launch_command_carries_no_settings(
    monkeypatch: pytest.MonkeyPatch, binary: List[str], command: Optional[List[str]]
) -> None:
    monkeypatch.delenv("VICOA_CODEX_BINARY", raising=False)
    monkeypatch.setattr(codex_native, "CodexNativeRunner", _Runner)
    monkeypatch.setattr(codex_native, "setup_logging", lambda *_, **__: None)
    chosen = ["--model", "gpt-5.5", "--reasoning-effort", "high"]
    chosen += ["--permission-mode", "bypassPermissions"]
    monkeypatch.setattr(sys, "argv", ["codex", "--api-key", "k", *chosen, *binary])

    assert codex_native.main() == 0

    assert _Runner.options["codex_binary_command"] == command
    assert _Runner.options["model"] == "gpt-5.5"
    assert _Runner.options["effort"] == "high"


@pytest.mark.asyncio
async def test_the_shell_env_reaches_the_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def spawn(**_options: Any) -> SimpleNamespace:
        return SimpleNamespace(transport=None)

    class Session(_Runner):
        async def start(self, *, report: bool) -> None: ...

    monkeypatch.setattr(codex_native, "spawn_codex_app_server", spawn)
    monkeypatch.setattr(codex_native, "CodexAppServerSession", Session)
    monkeypatch.setattr(codex_native, "codex_shell_env", lambda _: _SHELL_ENV)
    runner = codex_native.CodexNativeRunner(
        vicoa_api_key="k",
        vicoa_base_url="http://127.0.0.1:1",
        session_id="s",
        cwd="/tmp",
        agent_name="codex",
        initial_prompt=None,
        thread_id=None,
        auth_method="chatgpt",
        codex_api_key=None,
        openai_api_key=None,
    )

    await runner._start_codex(report=False)

    assert _Runner.options["shell_env"] == _SHELL_ENV


@pytest.mark.asyncio
async def test_a_new_thread_opens_with_the_model_effort_and_shell_env() -> None:
    async def scenario(codex, _session, _client) -> None:
        (opened,) = codex.sent("thread/start")
        assert opened["model"] == "gpt-5.5"
        assert opened["config"] == {**_SHELL_CONFIG, "model_reasoning_effort": "high"}

    await _with_session(scenario, model="gpt-5.5", effort="high", shell_env=_SHELL_ENV)


@pytest.mark.asyncio
async def test_a_new_thread_leaves_what_was_not_chosen_to_the_users_config() -> None:
    async def scenario(codex, _session, _client) -> None:
        (opened,) = codex.sent("thread/start")
        assert not {"model", "config"} & opened.keys()

    await _with_session(scenario)


@pytest.mark.asyncio
async def test_a_resumed_thread_keeps_its_model_and_effort_until_a_turn() -> None:
    async def scenario(codex, session, _client) -> None:
        def start_turn(_params: Dict[str, Any]) -> Dict[str, Any]:
            codex.turn_completed("turn-1")
            return {"turn": {"id": "turn-1"}}

        codex.handlers["turn/start"] = start_turn
        (resumed,) = codex.sent("thread/resume")
        assert "model" not in resumed
        assert resumed["config"] == _SHELL_CONFIG

        await session.on_user_message("go")
        (turn,) = codex.sent("turn/start")
        assert (turn["model"], turn["effort"]) == ("gpt-5.5", "high")

    await _with_session(
        scenario,
        handlers={"thread/resume": lambda p: {"thread": {"id": p["threadId"]}}},
        thread_id=THREAD,
        model="gpt-5.5",
        effort="high",
        shell_env=_SHELL_ENV,
    )


@pytest.mark.asyncio
async def test_a_thread_that_cannot_be_resumed_is_replaced_by_a_full_new_one() -> None:
    def refuse(_params: Dict[str, Any]) -> Dict[str, Any]:
        raise ValueError("no such thread")

    async def scenario(codex, session, _client) -> None:
        (opened,) = codex.sent("thread/start")
        assert opened["model"] == "gpt-5.5"
        assert opened["config"] == {**_SHELL_CONFIG, "model_reasoning_effort": "high"}
        assert session.thread_id == THREAD

    await _with_session(
        scenario,
        handlers={"thread/resume": refuse},
        thread_id="thread-old",
        model="gpt-5.5",
        effort="high",
        shell_env=_SHELL_ENV,
    )
