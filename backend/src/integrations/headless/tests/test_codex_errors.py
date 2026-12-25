from __future__ import annotations

from typing import Any, Callable, Dict, List, Optional

import pytest
from _fakes import FakeAsyncVicoaClient
from test_codex_app_server import _wait_until
from test_codex_commands import _Codex, _texts, _with_session

from integrations.headless.codex.errors import RETRY_NOTICE, custom_model_server
from integrations.headless.codex_app_server import CodexAppServerSession

BUSY = (
    "unexpected status 503 Service Unavailable: mini busy, "
    "url: http://127.0.0.1:18080/v1/responses"
)


def _error(codex: _Codex, message: str = BUSY, **params: Any) -> None:
    codex.notify(
        "error",
        **{
            "turnId": "turn-1",
            "willRetry": False,
            "error": {"message": message},
            **params,
        },
    )


def _failed(codex: _Codex, message: str = BUSY) -> None:
    turn = {"id": "turn-1", "status": "failed", "error": {"message": message}}
    codex.notify("turn/completed", turn=turn)


async def _chat_messages_of_turn(
    events: Callable[[_Codex], None], config: Optional[Dict[str, Any]] = None
) -> List[str]:
    texts: List[str] = []

    async def scenario(
        codex: _Codex, session: CodexAppServerSession, client: FakeAsyncVicoaClient
    ) -> None:
        codex.handlers["config/read"] = lambda _params: {"config": config or {}}
        await session.load_custom_model_server()

        def start_turn(_params: Dict[str, Any]) -> Dict[str, Any]:
            codex.turn_started("turn-1")
            events(codex)
            return {"turn": {"id": "turn-1"}}

        codex.handlers["turn/start"] = start_turn
        await session.on_user_message("hello")
        await _wait_until(lambda: session.status == "AWAITING_INPUT")
        texts.extend(_texts(client))

    await _with_session(scenario)
    return texts


@pytest.mark.asyncio
async def test_a_failed_turn_shows_its_error_once() -> None:
    def events(codex: _Codex) -> None:
        _error(codex)
        _failed(codex)

    assert await _chat_messages_of_turn(events) == [f"⚠️ **Codex error:** {BUSY}"]


@pytest.mark.asyncio
async def test_two_different_errors_of_a_turn_both_show() -> None:
    def events(codex: _Codex) -> None:
        _error(codex, "first")
        _failed(codex, "second")

    first, second = await _chat_messages_of_turn(events)
    assert "first" in first and "second" in second


@pytest.mark.asyncio
async def test_a_sub_agents_error_stays_out_of_the_chat() -> None:
    def events(codex: _Codex) -> None:
        _error(codex, threadId="child", turnId="c", willRetry=True)
        _error(codex, threadId="child", turnId="c")
        codex.turn_completed("turn-1")

    assert await _chat_messages_of_turn(events) == []


@pytest.mark.asyncio
async def test_retries_show_as_one_line_per_turn() -> None:
    def events(codex: _Codex) -> None:
        for attempt in (1, 2, 3):
            _error(codex, f"Reconnecting... {attempt}/5", willRetry=True)
        _error(codex)
        _failed(codex)

    assert await _chat_messages_of_turn(events) == [
        RETRY_NOTICE,
        f"⚠️ **Codex error:** {BUSY}",
    ]


@pytest.mark.asyncio
async def test_any_error_names_the_users_own_model_server() -> None:
    config = {"openai_base_url": "http://127.0.0.1:18080/v1"}
    message = "Incomplete response returned, reason: max_output_tokens"
    assert await _chat_messages_of_turn(
        lambda codex: _failed(codex, message), config
    ) == [
        f"⚠️ **Codex error:** {message}\n\n"
        "Codex is using the model server `127.0.0.1:18080`, set in your Codex config."
    ]


@pytest.mark.parametrize(
    ("provider", "config", "server"),
    [
        ("openai", {}, None),
        ("openai", {"openai_base_url": None}, None),
        ("ollama", {"model_providers": None}, None),
        (
            "deepseek",
            {"model_providers": {"deepseek": {"base_url": "https://api.deepseek.com"}}},
            "api.deepseek.com",
        ),
        (
            "mini",
            {"model_providers": {"mini": {"base_url": "http://me:pw@[::1]:8080/v1"}}},
            "[::1]:8080",
        ),
    ],
)
def test_custom_model_server(
    provider: str, config: Dict[str, Any], server: Optional[str]
) -> None:
    assert custom_model_server(provider, config) == server
