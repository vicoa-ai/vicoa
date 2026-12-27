"""Model listings -> model entries, against what each CLI really answers.

The fixtures under ``fixtures/model_listings`` are trimmed captures of the
metadata calls the daemon makes (no prompt is ever sent): Claude's
``list_models`` control request, Codex's ``model/list``, pi's and omp's
``get_available_models`` and ``opencode models --verbose``.
"""

from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path
from typing import Any

import pytest

from integrations.headless import model_discovery as md
from protocol.agent_models import normalize_model_entries

FIXTURES = Path(__file__).parent / "fixtures" / "model_listings"


def _load(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text())


def _by_id(entries: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {e["id"]: e for e in entries}


# --- Claude ------------------------------------------------------------------

_CLAUDE_CATALOG = [
    {"id": "claude-opus-5-5", "label": "Opus 5.5"},
    {"id": "claude-haiku-4-5", "label": "Haiku 4.5"},
    {"id": "claude-opus-4-6", "label": "Opus 4.6"},
    {"id": "claude-opus-4-6[1m]", "label": "Opus 4.6 (1M context)"},
]


def test_claude_aliases_become_the_models_they_resolve_to() -> None:
    entries = md.claude_entries(
        _load("claude_list_models.json"), catalog_models=_CLAUDE_CATALOG
    )
    ids = [e["id"] for e in entries]
    assert "default" not in ids
    assert not {"opus", "sonnet", "haiku", "fable"} & set(ids)
    assert {
        "claude-opus-5-5",
        "claude-fable-5-2",
        "claude-sonnet-5-5",
        "claude-haiku-5-5",
    } <= set(ids)
    assert len(ids) == len(set(ids))
    by_id = _by_id(entries)
    # `default` only marks which model is the CLI's own default.
    assert [e["id"] for e in entries if e.get("is_default")] == ["claude-opus-5-5"]
    assert by_id["claude-opus-5-5"]["label"] == "Opus 5.5"


def test_claude_lists_each_family_together_newest_first() -> None:
    """The CLI lists Opus and Sonnet 5.6, which it learned of after its build,
    after every older model."""
    entries = md.claude_entries(
        _load("claude_list_models.json"), catalog_models=_CLAUDE_CATALOG
    )
    assert [e["id"] for e in entries] == [
        "claude-opus-5-6",
        "claude-opus-5-5",
        "claude-opus-5",
        "claude-opus-4-8",
        "claude-opus-4-7",
        "claude-opus-4-6",
        "claude-opus-4-6[1m]",
        "claude-fable-5-2",
        "claude-fable-5-1",
        "claude-fable-5",
        "claude-sonnet-5-6",
        "claude-sonnet-5-5",
        "claude-sonnet-5",
        "claude-sonnet-4-6",
        "claude-haiku-5-5",
        "claude-haiku-4-5",
    ]


def test_claude_families_come_from_the_cli_aliases() -> None:
    """``nova`` is a family only the CLI knows; ``my-proxy`` belongs to none."""
    raw = [
        {
            "value": "claude-nova-1",
            "resolvedModel": "claude-nova-1",
            "displayName": "Nova 1",
            "overflow": True,
        },
        {"value": "nova", "resolvedModel": "claude-nova-2", "displayName": "Nova 2"},
        {"value": "my-proxy", "resolvedModel": "my-proxy", "displayName": "Proxy"},
        {"value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus"},
        {
            "value": "claude-opus-5",
            "resolvedModel": "claude-opus-5",
            "displayName": "Opus 5",
            "overflow": True,
        },
        {
            "value": "claude-nova-1-5",
            "resolvedModel": "claude-nova-1-5",
            "displayName": "Nova 1.5",
            "overflow": True,
        },
    ]
    assert [e["id"] for e in md.claude_entries(raw)] == [
        "claude-nova-2",
        "claude-nova-1-5",
        "claude-nova-1",
        "my-proxy",
        "claude-opus-5-5",
        "claude-opus-5",
    ]


def test_claude_date_in_an_id_is_not_its_version() -> None:
    raw = [
        {"value": "sonnet", "resolvedModel": "claude-sonnet-5-5"},
        {"value": "claude-sonnet-5-20260101", "overflow": True},
    ]
    assert [e["id"] for e in md.claude_entries(raw)] == [
        "claude-sonnet-5-5",
        "claude-sonnet-5-20260101",
    ]


def test_claude_efforts_come_from_each_model() -> None:
    by_id = _by_id(
        md.claude_entries(
            _load("claude_list_models.json"), catalog_models=_CLAUDE_CATALOG
        )
    )
    assert by_id["claude-opus-5-5"]["efforts"] == [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
    ]
    # No xhigh on 4.6; thinking can be turned off there.
    assert by_id["claude-opus-4-6"]["efforts"] == [
        "low",
        "medium",
        "high",
        "max",
        "off",
    ]
    assert by_id["claude-haiku-4-5"]["efforts"] == []
    assert "default_effort" not in by_id["claude-opus-5-5"]


def test_claude_dated_id_keeps_the_catalog_id_and_older_models_go_below() -> None:
    by_id = _by_id(
        md.claude_entries(
            _load("claude_list_models.json"), catalog_models=_CLAUDE_CATALOG
        )
    )
    assert "claude-haiku-4-5-20251001" not in by_id
    assert by_id["claude-haiku-4-5"]["more"] is True
    assert "more" not in by_id["claude-opus-5-5"]


def test_claude_1m_variant_follows_its_base_model() -> None:
    entries = md.claude_entries(
        _load("claude_list_models.json"), catalog_models=_CLAUDE_CATALOG
    )
    ids = [e["id"] for e in entries]
    base = ids.index("claude-opus-4-6")
    assert ids[base + 1] == "claude-opus-4-6[1m]"
    variant = entries[base + 1]
    assert variant["label"] == "Opus 4.6 (1M context)"
    assert variant["efforts"] == entries[base]["efforts"]
    assert "is_default" not in variant


def test_claude_custom_alias_is_not_listed_twice() -> None:
    """``"model": "opus"`` in settings.json is the alias the CLI resolved."""
    entries = md.claude_entries(
        _load("claude_list_models.json"),
        catalog_models=_CLAUDE_CATALOG,
        custom_ids=["opus", "claude-haiku-4-5-20251001", "my-gateway-model"],
    )
    ids = [e["id"] for e in entries]
    assert "opus" not in ids
    assert ids.count("claude-haiku-4-5") == 1
    assert ids[-1] == "my-gateway-model"


def test_claude_cli_without_effort_reporting_leaves_efforts_unknown() -> None:
    entries = md.claude_entries(
        [{"value": "claude-x", "resolvedModel": "claude-x", "displayName": "X"}]
    )
    assert entries == [{"id": "claude-x", "label": "X"}]


def test_claude_garbage_is_empty() -> None:
    assert md.claude_entries(None) == []
    assert md.claude_entries([1, "x", {"value": ""}]) == []


# --- Codex -------------------------------------------------------------------


def test_codex_model_list() -> None:
    entries = md.codex_entries(_load("codex_model_list.json"))
    by_id = _by_id(entries)
    luna = by_id["gpt-6-luna"]
    assert luna["is_default"] is True
    assert luna["efforts"] == ["low", "medium", "high", "xhigh", "max"]
    assert luna["default_effort"] == "medium"
    terra = by_id["gpt-5.6-terra"]
    assert terra["hidden"] is True and terra["more"] is True
    assert terra["efforts"][-1] == "ultra"
    assert {"gpt-reserve", "codex-auto-review"} <= set(by_id)
    assert entries == normalize_model_entries(entries)


def test_codex_keeps_its_order_with_hidden_models_last() -> None:
    entries = md.codex_entries(_load("codex_model_list.json"))
    assert [e["id"] for e in entries] == [
        "gpt-6-luna",
        "gpt-5.6-luna",
        "gpt-reserve",
        "gpt-5.6-terra",
        "codex-auto-review",
    ]


# --- pi / omp ----------------------------------------------------------------


def test_pi_efforts_follow_the_thinking_level_map() -> None:
    by_id = _by_id(md.pi_family_entries(_load("pi_get_available_models.json")))
    assert by_id["anthropic/claude-opus-5-5"]["label"] == "Claude Opus 5.5"
    # `off` and `minimal` mapped to null: unsupported.
    assert by_id["anthropic/claude-opus-5-5"]["efforts"] == [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
    ]
    # No map at all: the five base levels, no xhigh/max (opt-in levels).
    assert by_id["anthropic/claude-haiku-4-5"]["efforts"] == [
        "off",
        "minimal",
        "low",
        "medium",
        "high",
    ]
    assert by_id["anthropic/claude-opus-4-6"]["efforts"][-1] == "max"
    assert "xhigh" not in by_id["anthropic/claude-opus-4-6"]["efforts"]
    assert by_id["kimi-coding/k3"]["efforts"] == ["low", "high", "max"]


def test_pi_levels_the_launcher_drops_are_left_out() -> None:
    entries = md.pi_family_entries(
        _load("pi_get_available_models.json"),
        accepted_levels=("off", "low", "medium", "high"),
    )
    assert _by_id(entries)["kimi-coding/k3"]["efforts"] == ["low", "high"]


def test_pi_model_without_reasoning_has_no_efforts() -> None:
    entries = md.pi_family_entries(
        [{"id": "m", "provider": "p", "name": "M", "reasoning": False}]
    )
    assert entries == [{"id": "p/m", "label": "M", "efforts": []}]


def test_omp_lists_its_efforts_and_never_auto() -> None:
    raw = _load("omp_get_available_models.json")
    entries = md.pi_family_entries(raw)
    assert entries[0]["id"] == "openai-codex/gpt-5.6-luna"
    assert entries[0]["efforts"] == ["low", "medium", "high", "xhigh", "max"]
    raw[0]["thinking"] = {
        "mode": "effort",
        "efforts": ["auto", "low", "high"],
        "defaultLevel": "high",
    }
    entry = md.pi_family_entries(raw)[0]
    assert entry["efforts"] == ["low", "high"]
    assert entry["default_effort"] == "high"


# --- Antigravity -------------------------------------------------------------


def test_antigravity_ids_carry_their_effort() -> None:
    entries = md.antigravity_entries(
        [
            {"id": "gemini-4-hydrogen-high", "label": "Gemini 4 Hydrogen (High)"},
            {"id": "gemini-4-hydrogen-low", "label": "Gemini 4 Hydrogen (Low)"},
            {"id": "claude-sonnet-5", "label": "Claude Sonnet 5"},
        ],
        default_id="gemini-4-hydrogen-high",
    )
    assert entries[0] == {
        "id": "gemini-4-hydrogen-high",
        "label": "Gemini 4 Hydrogen (High)",
        "family": "gemini-4-hydrogen",
        "family_label": "Gemini 4 Hydrogen",
        "effort": "high",
        "is_default": True,
    }
    assert entries[1]["family"] == "gemini-4-hydrogen"
    assert "is_default" not in entries[1]
    assert entries[2] == {"id": "claude-sonnet-5", "label": "Claude Sonnet 5"}


# --- OpenCode ----------------------------------------------------------------


def test_opencode_verbose_listing() -> None:
    entries = md.opencode_entries(
        (FIXTURES / "opencode_models_verbose.txt").read_text()
    )
    by_id = _by_id(entries)
    assert list(by_id) == [
        "opencode/big-pickle",
        "opencode/deepseek-v4.1-flash-free",
        "opencode/hy4-flash-free",
        "opencode/nemotron-3.5-super-vl-free",
    ]
    assert by_id["opencode/big-pickle"]["label"] == "Big Pickle"
    assert by_id["opencode/big-pickle"]["efforts"] == []
    assert by_id["opencode/deepseek-v4.1-flash-free"]["efforts"] == [
        "low",
        "high",
        "max",
    ]
    assert by_id["opencode/hy4-flash-free"]["efforts"] == ["none", "high"]


def test_opencode_plain_listing_has_ids_only() -> None:
    entries = md.opencode_entries("opencode/a\nanthropic/claude-x\n\n")
    assert entries == [
        {"id": "opencode/a", "label": "opencode/a"},
        {"id": "anthropic/claude-x", "label": "anthropic/claude-x"},
    ]


def test_opencode_default_variant_is_not_an_effort() -> None:
    text = 'p/m\n{"name": "M", "variants": {"default": {}, "high": {}}}\n'
    assert md.opencode_entries(text) == [
        {"id": "p/m", "label": "M", "efforts": ["high"]}
    ]


# --- the probe process -------------------------------------------------------


def _script(tmp_path: Path, body: str) -> str:
    """A stand-in CLI: a Python script behind an executable shim."""
    script = tmp_path / "fake_cli.py"
    script.write_text(body)
    if os.name == "nt":
        shim = tmp_path / "fake_cli.cmd"
        shim.write_text(f'@"{sys.executable}" "{script}" %*\n')
    else:
        shim = tmp_path / "fake_cli"
        shim.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}" "$@"\n')
        shim.chmod(shim.stat().st_mode | stat.S_IXUSR)
    return str(shim)


def test_pi_probe_reads_the_answer_and_lets_the_cli_exit(tmp_path: Path) -> None:
    """The CLI gets its input closed (not a kill), so it can release its locks."""
    marker = tmp_path / "exited-cleanly"
    binary = _script(
        tmp_path,
        "import json, sys\n"
        "print('starting up', flush=True)\n"
        "for line in sys.stdin:\n"
        "    req = json.loads(line)\n"
        "    print(json.dumps({'id': req['id'], 'type': 'response', 'success': True,\n"
        "        'data': {'models': [{'id': 'm', 'provider': 'p', 'name': 'M'}]}}),\n"
        "        flush=True)\n"
        f"open({str(marker)!r}, 'w').close()\n",
    )
    models = md.probe_pi_family(binary, env=dict(os.environ), cwd=str(tmp_path))
    assert models == [{"id": "m", "provider": "p", "name": "M"}]
    assert marker.exists()


_CODEX_CLI = """
import json, sys
ANSWERS = {
    "initialize": {},
    "model/list": {"data": [{"id": "gpt-6-luna"}]},
    "config/read": {"config": {"sandbox_mode": "read-only"}},
    "permissionProfile/list": {"data": [{"id": ":workspace"}, {"id": ":read-only"}]},
}
if "--old" in __file__:
    del ANSWERS["config/read"], ANSWERS["permissionProfile/list"]
for line in sys.stdin:
    request = json.loads(line)
    if "id" not in request:
        continue
    answer = ANSWERS.get(request["method"])
    reply = {"error": {"code": -32600}} if answer is None else {"result": answer}
    print(json.dumps({"id": request["id"], **reply}), flush=True)
"""


@pytest.mark.parametrize(
    ("folder", "modes"),
    [("codex", ["default", "ask", "auto", "readOnly"]), ("codex--old", [])],
)
def test_codex_probe_reads_the_permission_modes(
    tmp_path: Path, folder: str, modes: list[str]
) -> None:
    home = tmp_path / folder
    home.mkdir()
    probe = md.probe_codex(_script(home, _CODEX_CLI), env=dict(os.environ))
    assert probe.models == [{"id": "gpt-6-luna"}]
    assert [entry["id"] for entry in probe.permissions.entries] == modes


def test_probe_times_out_on_a_silent_cli(tmp_path: Path) -> None:
    binary = _script(tmp_path, "import time\ntime.sleep(60)\n")
    with pytest.raises(md.ProbeError, match="timed out"):
        md.probe_pi_family(binary, env=dict(os.environ), cwd=str(tmp_path), timeout=1)


def test_probe_reports_a_failed_answer(tmp_path: Path) -> None:
    binary = _script(
        tmp_path,
        "import json, sys\n"
        "req = json.loads(sys.stdin.readline())\n"
        "print(json.dumps({'id': req['id'], 'success': False, 'error': 'no auth'}))\n",
    )
    with pytest.raises(md.ProbeError, match="no auth"):
        md.probe_pi_family(binary, env=dict(os.environ), cwd=str(tmp_path))


def test_probe_of_a_missing_binary_is_a_probe_error(tmp_path: Path) -> None:
    with pytest.raises(md.ProbeError):
        md.probe_pi_family(
            str(tmp_path / "absent"), env=dict(os.environ), cwd=str(tmp_path)
        )


def test_opencode_refresh_asks_the_cli_and_reports_how_it_went(tmp_path: Path) -> None:
    asked = tmp_path / "asked"
    binary = _script(
        tmp_path,
        f"import pathlib, sys\npathlib.Path({str(asked)!r}).write_text(' '.join(sys.argv[1:]))\n",
    )
    assert md.refresh_opencode_models(binary, env=os.environ) is True
    assert asked.read_text() == "models --refresh"

    failing = _script(tmp_path, "raise SystemExit(1)")
    assert md.refresh_opencode_models(failing, env=os.environ) is False


def test_opencode_refresh_gives_up_on_a_cli_that_hangs(tmp_path: Path) -> None:
    binary = _script(tmp_path, "import time\ntime.sleep(60)")
    assert md.refresh_opencode_models(binary, env=os.environ, timeout=0.5) is False
