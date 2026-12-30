"""`vicoa agent instructions|memory|remember|forget|report`: the requests they make, and what
an agent reads back. The endpoints: `servers/tests/test_agent_chats.py`."""

import io
import sys
from uuid import UUID

import pytest

from vicoa import cli
from vicoa.commands import agent

SESSION = "11111111-1111-4111-8111-111111111111"


@pytest.fixture
def sent(monkeypatch) -> list[tuple[str, str, dict | None, dict | None]]:
    calls: list[tuple[str, str, dict | None, dict | None]] = []

    def request(
        args,
        api_key: str,
        method: str,
        endpoint: str,
        *,
        params: dict | None = None,
        json: dict | None = None,
    ) -> object:
        calls.append((method, endpoint, params, json))
        if endpoint == "/api/v1/agents":
            return [{"id": "a-1", "name": "Scout"}]
        return {
            "agent_name": "Scout",
            "content": "- Skip drafts",
            "revision": 4,
            "line": "Skip drafts",
            "changed": True,
        }

    monkeypatch.setattr(agent, "_request", request)
    monkeypatch.setenv("VICOA_API_KEY", "k")
    monkeypatch.setenv("VICOA_AGENT_INSTANCE_ID", SESSION)
    return calls


def _run(monkeypatch, *argv: str, stdin: str = "") -> int:
    monkeypatch.setattr(sys, "argv", ["vicoa", "agent", *argv])
    monkeypatch.setattr(sys, "stdin", io.StringIO(stdin))
    with pytest.raises(SystemExit) as exited:
        cli.main()
    code = exited.value.code
    return code if isinstance(code, int) else 0


def test_memory_prints_the_document_alone(sent, monkeypatch, capsys):
    assert _run(monkeypatch, "memory") == 0
    out = capsys.readouterr()
    assert out.out == "- Skip drafts\n"
    assert "revision 4" in out.err
    assert sent == [
        ("GET", "/api/v1/agent-documents/memory", {"session_id": SESSION}, None)
    ]


def test_rewrite_from_stdin(sent, monkeypatch):
    _run(
        monkeypatch, "memory", "--rewrite", "-", "--revision", "4", stdin="- a\n- `b`\n"
    )
    assert sent[-1] == (
        "PUT",
        "/api/v1/agent-documents/memory",
        {"session_id": SESSION},
        {"content": "- a\n- `b`", "base_revision": 4},
    )


def test_remember_and_forget(sent, monkeypatch, capsys):
    _run(monkeypatch, "remember", "Skip drafts", "--section", "Reports")
    _run(monkeypatch, "forget", "drafts", "--agent-profile", "scout")
    assert [(method, path, params, body) for method, path, params, body in sent] == [
        (
            "POST",
            "/api/v1/agent-documents/memory/add",
            {"session_id": SESSION},
            {"note": "Skip drafts", "section": "Reports"},
        ),
        ("GET", "/api/v1/agents", None, None),
        (
            "POST",
            "/api/v1/agent-documents/memory/drop",
            {"agent_profile_id": "a-1"},
            {"note": "drafts"},
        ),
    ]
    assert capsys.readouterr().out == (
        "Saved to memory: Skip drafts\nRemoved from memory: Skip drafts\n"
    )


@pytest.mark.parametrize(
    ("argv", "path", "body", "said"),
    [
        (
            ("--add", "Skip drafts", "--section", "Reports"),
            "add",
            {"note": "Skip drafts", "section": "Reports"},
            "Added: Skip drafts\n",
        ),
        (("--remove", "drafts"), "drop", {"note": "drafts"}, "Removed: Skip drafts\n"),
    ],
)
def test_one_line_of_its_instructions(
    sent, monkeypatch, capsys, argv, path, body, said
):
    assert _run(monkeypatch, "instructions", *argv) == 0
    url = f"/api/v1/agent-documents/instructions/{path}"
    assert sent == [("POST", url, {"session_id": SESSION}, body)]
    assert capsys.readouterr().out == said


def test_all_of_its_instructions(sent, monkeypatch, capsys):
    _run(monkeypatch, "instructions")
    _run(monkeypatch, "instructions", "--rewrite", "-", stdin="Reviews PRs.\n")
    url, about = "/api/v1/agent-documents/instructions", {"session_id": SESSION}
    assert sent == [
        ("GET", url, about, None),
        ("PUT", url, about, {"content": "Reviews PRs."}),
    ]
    assert capsys.readouterr().out == "- Skip drafts\nSaved Scout's instructions.\n"


def test_report(sent, monkeypatch):
    _run(monkeypatch, "report", "-", stdin="2 PRs wait on you\n")
    [(method, path, _, body)] = sent
    assert (method, path) == ("POST", "/api/v1/agent-reports")
    assert body is not None
    assert (body["session_id"], body["content"]) == (SESSION, "2 PRs wait on you")
    assert UUID(body["message_id"])


@pytest.mark.parametrize("argv", [("memory",), ("report", "done")])
def test_outside_a_session(sent, monkeypatch, capsys, argv):
    monkeypatch.delenv("VICOA_AGENT_INSTANCE_ID")
    assert _run(monkeypatch, *argv) == 2
    assert sent == []
    assert "session of the agent" in capsys.readouterr().err
