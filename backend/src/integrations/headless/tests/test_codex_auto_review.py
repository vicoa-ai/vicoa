from __future__ import annotations

from typing import Any, Dict, Optional

import pytest

from integrations.headless.codex.auto_review import AutoReviews

_COMMAND = {
    "type": "command",
    "source": "unifiedExec",
    "command": "git push origin main",
    "cwd": "/repo",
}


def _review(
    action: Optional[Dict[str, Any]] = None, status: str = "denied", **params: Any
) -> Dict[str, Any]:
    return {
        "threadId": "thread-1",
        "turnId": "turn-1",
        "reviewId": "review-1",
        "targetItemId": "call-1",
        "startedAtMs": 10,
        "completedAtMs": 20,
        "review": {
            "status": status,
            "riskLevel": "high",
            "userAuthorization": "low",
            "rationale": "It publishes to a shared branch.",
        },
        "action": action or _COMMAND,
        **params,
    }


def _label(notice: Optional[str]) -> str:
    assert notice is not None
    return notice.split("[OPTIONS]\n1. ")[1].split("\n")[0]


def test_a_denial_shows_the_action_the_reason_and_a_way_past_it() -> None:
    reviews = AutoReviews()
    notice = reviews.notice(_review())
    assert notice is not None
    assert "```bash\ngit push origin main\n```" in notice
    assert "It publishes to a shared branch." in notice
    assert _label(notice) == "Allow anyway: git push origin main"


def test_codex_gets_its_own_event_back() -> None:
    reviews = AutoReviews()
    denied = reviews.denied(_label(reviews.notice(_review())))
    assert denied is not None and denied.thread_id == "thread-1"
    assert denied.event == {
        "id": "review-1",
        "target_item_id": "call-1",
        "turn_id": "turn-1",
        "started_at_ms": 10,
        "completed_at_ms": 20,
        "status": "denied",
        "risk_level": "high",
        "user_authorization": "low",
        "rationale": "It publishes to a shared branch.",
        "decision_source": "agent",
        "action": {
            "type": "command",
            "source": "unified_exec",
            "command": "git push origin main",
            "cwd": "/repo",
        },
    }


@pytest.mark.parametrize(
    ("action", "summary", "core"),
    [
        (
            {
                "type": "networkAccess",
                "target": "db:5432",
                "host": "db",
                "protocol": "socks5Tcp",
                "port": 5432,
            },
            "Connect to db:5432",
            {"type": "network_access", "protocol": "socks5_tcp"},
        ),
        (
            {"type": "applyPatch", "cwd": "/repo", "files": ["/etc/hosts"]},
            "Edit /etc/hosts",
            {"type": "apply_patch"},
        ),
        (
            {"type": "mcpToolCall", "server": "linear", "toolName": "create_issue"},
            "linear: create_issue",
            {"type": "mcp_tool_call", "tool_name": "create_issue"},
        ),
    ],
)
def test_other_actions(
    action: Dict[str, Any], summary: str, core: Dict[str, Any]
) -> None:
    reviews = AutoReviews()
    label = _label(reviews.notice(_review(action)))
    assert label == f"Allow anyway: {summary}"
    denied = reviews.denied(label)
    assert denied is not None
    assert core.items() <= denied.event["action"].items()


def test_commands_cut_to_the_same_label_get_buttons_of_their_own() -> None:
    reviews = AutoReviews()
    long = "deploy " + "x" * 100
    first = _label(reviews.notice(_review({**_COMMAND, "command": long + "1"})))
    second = _label(reviews.notice(_review({**_COMMAND, "command": long + "2"})))
    again = _label(reviews.notice(_review({**_COMMAND, "command": long + "1"})))
    assert first == again != second
    for label, end in ((first, "1"), (second, "2")):
        denied = reviews.denied(label)
        assert denied is not None and denied.event["action"]["command"].endswith(end)


@pytest.mark.parametrize("status", ["approved", "aborted", "inProgress"])
def test_nothing_to_say_when_nothing_was_blocked(status: str) -> None:
    assert AutoReviews().notice(_review(status=status)) is None


def test_no_button_where_codex_takes_no_approval() -> None:
    timed_out = AutoReviews().notice(_review(status="timedOut"))
    assert timed_out is not None and "[OPTIONS]" not in timed_out
    stdin = {"type": "writeStdin", "stdin": "yes\n", "cwd": "/repo"}
    blocked = AutoReviews().notice(_review(stdin))
    assert blocked is not None and "[OPTIONS]" not in blocked
