"""Unit tests for ``vicoa session archive``: the status the app's Archive sets,
one request per session, carrying on past a refusal; the calling session's own
id waits for the end of the turn."""

from __future__ import annotations

import json
import types

import pytest

from vicoa.commands import instance as I
from vicoa.commands._api import RequestError

A = "11111111-1111-1111-1111-111111111111"
B = "22222222-2222-2222-2222-222222222222"


def _args(*ids: str, as_json: bool = False):
    return types.SimpleNamespace(
        session_ids=list(ids), json=as_json, api_key="k", base_url=None
    )


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[tuple]:
    """A server that archives anything but ``B``."""
    monkeypatch.delenv("VICOA_AGENT_INSTANCE_ID", raising=False)
    calls: list[tuple] = []

    def fake_request(args, api_key, method, endpoint, *, json=None, **_):
        calls.append((method, endpoint, json))
        if B in endpoint:
            raise RequestError(404, "Agent instance not found")
        return {"success": True}

    monkeypatch.setattr(I, "request", fake_request)
    return calls


def test_archive_sets_completed_on_each_session(sent, capsys) -> None:
    assert I._cmd_archive(_args(A), "k") == 0
    assert sent == [
        (
            "PUT",
            f"/api/v1/agent-instances/{A}/status",
            {"status": "COMPLETED", "archive_started": True},
        )
    ]
    assert capsys.readouterr().out.strip() == f"Archived session {A}."


def test_archive_reports_a_failure_and_carries_on(sent, capsys) -> None:
    assert I._cmd_archive(_args(B, A), "k") == 1
    assert [endpoint for _, endpoint, _ in sent] == [
        f"/api/v1/agent-instances/{B}/status",
        f"/api/v1/agent-instances/{A}/status",
    ]
    captured = capsys.readouterr()
    assert f"Couldn't archive {B}: Agent instance not found" in captured.err
    assert f"Archived session {A}." in captured.out


def test_archive_json_lists_every_result(sent, capsys) -> None:
    assert I._cmd_archive(_args(A, B, as_json=True), "k") == 1
    assert json.loads(capsys.readouterr().out) == [
        {"id": A, "archived": True, "after_turn": False, "error": None},
        {
            "id": B,
            "archived": False,
            "after_turn": False,
            "error": "Agent instance not found",
        },
    ]


def test_archive_wants_full_ids(sent) -> None:
    with pytest.raises(SystemExit) as exc:
        I._cmd_archive(_args("1111"), "k")
    assert exc.value.code == 2
    assert sent == []


def _run_as_session_a(
    monkeypatch: pytest.MonkeyPatch,
    row_metadata: dict | None,
    *,
    old_server: bool = False,
) -> list[tuple]:
    monkeypatch.setenv("VICOA_AGENT_INSTANCE_ID", A.upper())
    calls: list[tuple] = []

    def fake_request(args, api_key, method, endpoint, *, json=None, **_):
        calls.append((method, endpoint, json))
        if method == "GET":
            return {"agent_instance_id": A, "instance_metadata": row_metadata}
        if old_server and endpoint.endswith("/archive-after-turn"):
            raise RequestError(404, "Not Found")
        return {"success": True}

    monkeypatch.setattr(I, "request", fake_request)
    return calls


def test_own_session_is_archived_when_the_turn_ends(monkeypatch, capsys) -> None:
    sent = _run_as_session_a(monkeypatch, {"self_archive": "after_turn"})

    assert I._cmd_archive(_args(A), "k") == 0

    assert sent == [
        ("GET", f"/api/v1/agent-instances/{A}", None),
        ("POST", f"/api/v1/agent-instances/{A}/archive-after-turn", None),
    ]
    assert capsys.readouterr().out.strip() == (
        "This session will be archived when this turn ends."
    )


def test_own_session_json_says_after_turn(monkeypatch, capsys) -> None:
    _run_as_session_a(monkeypatch, {"self_archive": "after_turn"})

    assert I._cmd_archive(_args(A, as_json=True), "k") == 0

    assert json.loads(capsys.readouterr().out) == [
        {"id": A, "archived": False, "after_turn": True, "error": None}
    ]


def test_own_terminal_session_is_archived_at_once(monkeypatch, capsys) -> None:
    sent = _run_as_session_a(monkeypatch, {"source": "terminal"})

    assert I._cmd_archive(_args(A), "k") == 0

    assert sent[-1] == (
        "PUT",
        f"/api/v1/agent-instances/{A}/status",
        {"status": "COMPLETED", "archive_started": True},
    )
    assert capsys.readouterr().out.strip() == f"Archived session {A}."


@pytest.mark.parametrize("metadata", [None, {}, {"source": "app"}])
def test_own_session_refused_when_its_wrapper_cant_wait(
    monkeypatch, capsys, metadata
) -> None:
    sent = _run_as_session_a(monkeypatch, metadata)

    assert I._cmd_archive(_args(A), "k") == 1

    assert [method for method, _, _ in sent] == ["GET"]
    assert "can't wait for the end of its turn" in capsys.readouterr().err


def test_own_session_refused_by_a_server_without_the_endpoint(
    monkeypatch, capsys
) -> None:
    sent = _run_as_session_a(
        monkeypatch, {"self_archive": "after_turn"}, old_server=True
    )

    assert I._cmd_archive(_args(A), "k") == 1

    assert [method for method, _, _ in sent] == ["GET", "POST"]
    assert "Update the server" in capsys.readouterr().err


def test_other_sessions_are_still_archived_at_once(monkeypatch) -> None:
    sent = _run_as_session_a(monkeypatch, {"self_archive": "after_turn"})

    assert I._cmd_archive(_args(B, A), "k") == 0

    assert sent[0] == (
        "PUT",
        f"/api/v1/agent-instances/{B}/status",
        {"status": "COMPLETED", "archive_started": True},
    )
    assert [method for method, _, _ in sent[1:]] == ["GET", "POST"]
