"""``vicoa session start`` against the machine's own model lists.

``--effort`` is checked against the efforts the machine's CLI lists for the
chosen model (not a list built into the CLI), and ``--list-models --machine``
prints those lists.
"""

from __future__ import annotations

import json
import types
from typing import Any, Optional

import pytest

from vicoa.commands import instance as I
from vicoa.commands._api import RequestError

_MACHINE = {"machine_id": "m-1", "display_name": "Studio"}
_LISTS = {
    "codex": [
        {
            "id": "gpt-6-luna",
            "label": "GPT-6 Luna",
            "efforts": ["low", "medium", "high", "max"],
            "is_default": True,
        },
        {
            "id": "gpt-5.6-terra",
            "label": "GPT-5.6 Terra",
            "efforts": ["low", "high", "ultra"],
            "more": True,
            "hidden": True,
        },
    ],
    "claude": [
        {"id": "claude-opus-5-5", "label": "Opus 5.5", "efforts": ["high", "max"]},
        {"id": "claude-haiku-4-5", "label": "Haiku 4.5", "efforts": [], "more": True},
        {"id": "claude-x", "label": "X"},
    ],
}


_MODES = {
    "codex": [
        {"id": "default", "label": "Ask for approval"},
        {"id": "profile:docs", "label": "docs"},
    ]
}
_REPORTED = {"agent_models": _LISTS, "agent_modes": _MODES}


def _serve(monkeypatch: pytest.MonkeyPatch, lists: Optional[dict] = _LISTS) -> list:
    calls: list = []

    def fake_request(args, api_key, method, endpoint, **kwargs: Any):
        calls.append((method, endpoint, kwargs.get("params")))
        if lists is None:
            raise RequestError(404, "Not Found")
        return {"agent_models": lists, "agent_modes": _MODES}

    monkeypatch.setattr(I, "request", fake_request)
    return calls


def _check(agent: str, meta: dict) -> None:
    I._check_effort_on_machine(types.SimpleNamespace(), "key", _MACHINE, agent, meta)


def test_effort_the_model_lists_passes(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _serve(monkeypatch)
    _check("codex", {"model": "gpt-5.6-terra", "reasoning_effort": "ultra"})
    assert calls == [
        ("GET", "/api/v1/machines/m-1/agent-models", {"include_hidden": "true"})
    ]


def test_effort_the_model_does_not_list_is_refused(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _serve(monkeypatch)
    with pytest.raises(SystemExit) as exc:
        _check("codex", {"model": "gpt-6-luna", "reasoning_effort": "ultra"})
    assert exc.value.code == 2
    err = capsys.readouterr().err
    assert "'gpt-6-luna' on Studio doesn't take effort 'ultra'" in err
    assert "low, medium, high, max" in err


def test_without_model_the_default_model_is_checked(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _serve(monkeypatch)
    with pytest.raises(SystemExit):
        _check("codex", {"reasoning_effort": "ultra"})
    assert "The default model ('gpt-6-luna')" in capsys.readouterr().err


def test_model_without_an_effort_setting(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _serve(monkeypatch)
    with pytest.raises(SystemExit):
        _check("claude", {"model": "claude-haiku-4-5", "thinking_effort": "high"})
    assert "has no effort setting" in capsys.readouterr().err


@pytest.mark.parametrize(
    "agent,meta,lists",
    [
        # Efforts unknown for this model: the CLI on the machine decides.
        ("claude", {"model": "claude-x", "thinking_effort": "max"}, _LISTS),
        # A model the machine never listed (a custom id).
        ("claude", {"model": "gateway-model", "thinking_effort": "max"}, _LISTS),
        # No default flagged in the list.
        ("claude", {"thinking_effort": "low"}, _LISTS),
        # Nothing reported yet.
        ("codex", {"reasoning_effort": "ultra"}, {}),
        # An older server without the route.
        ("codex", {"reasoning_effort": "ultra"}, None),
    ],
)
def test_no_list_to_check_against_lets_it_through(
    monkeypatch: pytest.MonkeyPatch, agent: str, meta: dict, lists: Optional[dict]
) -> None:
    _serve(monkeypatch, lists)
    _check(agent, meta)


def test_no_effort_no_request(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _serve(monkeypatch)
    _check("codex", {"model": "gpt-6-luna"})
    _check("opencode", {"reasoning_effort": "high"})
    assert calls == []


def test_print_machine_models(capsys: pytest.CaptureFixture[str]) -> None:
    assert I._print_machine_models(_MACHINE, _REPORTED, None) == 0
    out = capsys.readouterr().out
    assert "Models on Studio:" in out
    assert "  gpt-6-luna*  (GPT-6 Luna)  efforts: low, medium, high, max" in out
    assert "  gpt-5.6-terra  (GPT-5.6 Terra)  efforts: low, high, ultra  [more]" in out
    assert "  claude-haiku-4-5  (Haiku 4.5)  efforts: none  [more]" in out
    assert "  claude-x  (X)\n" in out
    assert "  permission modes: default (Ask for approval), profile:docs (docs)" in out
    assert out.index("\nclaude\n") < out.index("\ncodex\n")


def test_print_machine_models_filter_and_empty(
    capsys: pytest.CaptureFixture[str],
) -> None:
    I._print_machine_models(_MACHINE, _REPORTED, "codex")
    out = capsys.readouterr().out
    assert "gpt-6-luna" in out and "claude" not in out
    I._print_machine_models(_MACHINE, {"agent_models": {}, "agent_modes": {}}, None)
    assert "nothing reported yet" in capsys.readouterr().out


def _list_args(**over: Any) -> types.SimpleNamespace:
    base = {
        "list_machines": False,
        "list_models": True,
        "machine": "Studio",
        "agent": None,
        "json": False,
    }
    base.update(over)
    return types.SimpleNamespace(**base)


def test_list_models_with_machine_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _serve(monkeypatch)
    monkeypatch.setattr(I, "_select_machine", lambda args, key, ref: _MACHINE)
    assert I._cmd_start(_list_args(json=True, agent="codex"), "key") == 0
    data = json.loads(capsys.readouterr().out)
    assert list(data["agent_models"]) == ["codex"]
    assert data["agent_models"]["codex"][1]["efforts"][-1] == "ultra"


def test_list_models_falls_back_to_the_catalog_on_an_old_server(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _serve(monkeypatch, None)
    monkeypatch.setattr(I, "_select_machine", lambda args, key, ref: _MACHINE)
    assert I._cmd_start(_list_args(agent="codex"), "key") == 0
    captured = capsys.readouterr()
    assert "showing the catalog instead" in captured.err
    assert "reasoning efforts" in captured.out
