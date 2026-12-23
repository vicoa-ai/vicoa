"""The model list a running Claude session reports for the mid-session gear:
the CLI's ``list_models`` answer, the same list the daemon's probe caches for
the new-session picker.
"""

from __future__ import annotations

from typing import Any, Optional

import pytest

from integrations.headless import claude_model_catalog
from conftest import FakeAsyncVicoaClient


def _raw(value: str, resolved: str, label: str) -> dict[str, str]:
    return {"value": value, "resolvedModel": resolved, "displayName": label}


_INITIALIZE_MODELS = [
    _raw("default", "claude-opus-5-5", "Default (recommended)"),
    _raw("opus", "claude-opus-5-5", "Opus 5.5"),
    _raw("sonnet", "claude-sonnet-5-5", "Sonnet 5.5"),
]
_LIST_MODELS = [
    *_INITIALIZE_MODELS,
    _raw("claude-sonnet-5-6", "claude-sonnet-5-6", "Sonnet 5.6"),
]


class _FakeQuery:
    def __init__(self, answer: Optional[dict[str, Any]], error: bool) -> None:
        self._answer = answer
        self._error = error
        self.requests: list[dict[str, Any]] = []

    async def _send_control_request(
        self, request: dict[str, Any], timeout: float = 60.0
    ) -> dict[str, Any]:
        self.requests.append(request)
        if self._error:
            raise Exception("Unknown control request subtype: list_models")
        return self._answer or {}


class _FakeClaudeClient:
    def __init__(
        self, list_models_answer: Optional[dict[str, Any]] = None, error: bool = False
    ) -> None:
        self._query = _FakeQuery(list_models_answer, error)

    async def get_server_info(self) -> dict[str, Any]:
        return {"models": _INITIALIZE_MODELS}


@pytest.fixture(autouse=True)
def _no_custom_models(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        claude_model_catalog, "custom_claude_model_ids", lambda home, env: []
    )


async def test_reports_the_list_models_answer(make_runner) -> None:
    client = FakeAsyncVicoaClient()
    runner = make_runner(vicoa_client=client)
    runner.model = "claude-sonnet-5-6"
    runner.claude_client = _FakeClaudeClient({"models": _LIST_MODELS})

    await runner.discover_and_report_models()

    assert runner.claude_client._query.requests == [{"subtype": "list_models"}]
    reported = client.patch_calls[0]["session_config"]
    labels = {m["id"]: m["label"] for m in reported["available_models"]}
    assert labels["claude-sonnet-5-6"] == "Sonnet 5.6"
    assert reported["current_model"] == "claude-sonnet-5-6"


async def test_falls_back_to_initialize_when_the_cli_has_no_list_models(
    make_runner,
) -> None:
    client = FakeAsyncVicoaClient()
    runner = make_runner(vicoa_client=client)
    runner.claude_client = _FakeClaudeClient(error=True)

    await runner.discover_and_report_models()

    reported = client.patch_calls[0]["session_config"]
    assert [m["id"] for m in reported["available_models"]] == [
        "claude-opus-5-5",
        "claude-sonnet-5-5",
    ]
    assert reported["current_model"] == "claude-opus-5-5"
