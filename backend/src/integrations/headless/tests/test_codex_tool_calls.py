from typing import Any, Dict

import pytest

from integrations.headless.codex.item_renderer import render_item


def _mcp(arguments: Any, **fields: Any) -> Dict[str, Any]:
    return {
        "type": "mcpToolCall",
        "id": "call_1",
        "server": "tracker",
        "tool": "get_issue",
        "status": "completed",
        "arguments": arguments,
        **fields,
    }


@pytest.mark.parametrize(
    ("arguments", "row"),
    [
        ({"id": "ISSUE-42"}, "mcp__tracker__get_issue"),
        ({"query": "login"}, "mcp__tracker__get_issue - `login`"),
        (
            {"code": "await cua.getState()", "title": "Checking the window\nnow"},
            "mcp__tracker__get_issue - `Checking the window`",
        ),
        (
            {"title": " ", "url": "https://a.dev"},
            "mcp__tracker__get_issue - `https://a.dev`",
        ),
        (None, "mcp__tracker__get_issue"),
    ],
)
def test_an_mcp_call_is_a_tool_row(arguments: Any, row: str) -> None:
    assert render_item(_mcp(arguments)) == f"🔧 Using tool: {row}"


def test_a_failed_mcp_call_says_why() -> None:
    item = _mcp({}, status="failed", error={"message": "issue not found"})

    assert render_item(item) == (
        "🔧 Using tool: mcp__tracker__get_issue\n   Error: issue not found"
    )


@pytest.mark.parametrize(
    ("fields", "row"),
    [
        ({"query": "safari login"}, "WebSearch - `safari login`"),
        (
            {"query": "", "action": {"type": "openPage", "url": "https://a.dev"}},
            "WebSearch - `https://a.dev`",
        ),
        ({"query": "", "action": None}, "WebSearch"),
    ],
)
def test_a_web_search_is_a_tool_row(fields: Dict[str, Any], row: str) -> None:
    item = {"type": "webSearch", "id": "ws_1", **fields}

    assert render_item(item) == f"🔧 Using tool: {row}"
