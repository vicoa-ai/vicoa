"""Unit tests for ``vicoa session archive``: the status the app's Archive sets,
one request per session, carrying on past a refusal."""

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
        ("PUT", f"/api/v1/agent-instances/{A}/status", {"status": "COMPLETED"})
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
        {"id": A, "archived": True, "error": None},
        {"id": B, "archived": False, "error": "Agent instance not found"},
    ]


def test_archive_wants_full_ids(sent) -> None:
    with pytest.raises(SystemExit) as exc:
        I._cmd_archive(_args("1111"), "k")
    assert exc.value.code == 2
    assert sent == []
