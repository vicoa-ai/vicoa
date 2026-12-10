"""The model-entry contract shared by the daemon, the servers and the CLI."""

from __future__ import annotations

import pytest

from protocol.agent_models import (
    carry_over_fields,
    is_valid_effort_id,
    merge_into,
    normalize_model_entries,
    visible_entries,
)


@pytest.mark.parametrize("value", ["low", "xhigh", "ultra", "max", "off", "x_2-b"])
def test_plain_tokens_are_effort_ids(value: str) -> None:
    assert is_valid_effort_id(value)


@pytest.mark.parametrize(
    "value",
    ["", "High", "-c", "high model=x", "a;b", "1high", "x" * 33, None, 3, ["low"]],
)
def test_anything_else_is_not(value: object) -> None:
    assert not is_valid_effort_id(value)


def test_normalize_keeps_known_fields_only() -> None:
    entries = normalize_model_entries(
        [
            {
                "id": " m ",
                "label": "",
                "efforts": ["low", "low", "BAD", "high"],
                "default_effort": "high",
                "effort": "low",
                "is_default": True,
                "more": 1,
                "hidden": False,
                "family": "fam",
                "family_label": "  ",
                "cost": 3,
            },
            {"id": "m", "label": "duplicate"},
            {"label": "no id"},
            None,
        ]
    )
    assert entries == [
        {
            "id": "m",
            "label": "m",
            "efforts": ["low", "high"],
            "default_effort": "high",
            "effort": "low",
            "is_default": True,
            "family": "fam",
        }
    ]


def test_empty_efforts_list_is_kept() -> None:
    """``[]`` (no effort setting) and absent (unknown) mean different things."""
    assert normalize_model_entries([{"id": "a", "efforts": []}, {"id": "b"}]) == [
        {"id": "a", "label": "a", "efforts": []},
        {"id": "b", "label": "b"},
    ]


def test_efforts_are_capped() -> None:
    efforts = [f"e{i}" for i in range(40)]
    (entry,) = normalize_model_entries([{"id": "a", "efforts": efforts}])
    assert entry["efforts"] == efforts[:16]


def test_carry_over_fills_missing_fields_but_not_the_label() -> None:
    existing = [{"id": "a", "label": "Old", "efforts": ["low"], "more": True}]
    incoming = [{"id": "a", "label": "New"}, {"id": "b", "label": "B"}]
    assert carry_over_fields(incoming, existing) == [
        {"id": "a", "label": "New", "efforts": ["low"], "more": True},
        {"id": "b", "label": "B"},
    ]


def test_merge_into_never_drops_and_appends_new_ids() -> None:
    existing = [
        {"id": "a", "label": "A", "efforts": ["low"], "is_default": True},
        {"id": "h", "label": "H", "hidden": True},
    ]
    incoming = [{"id": "a", "label": "A2"}, {"id": "c", "label": "C"}]
    assert merge_into(existing, incoming) == [
        {"id": "a", "label": "A2", "efforts": ["low"], "is_default": True},
        {"id": "h", "label": "H", "hidden": True},
        {"id": "c", "label": "C"},
    ]


def test_merge_into_moves_the_default() -> None:
    existing = [
        {"id": "a", "label": "A", "is_default": True},
        {"id": "b", "label": "B"},
    ]
    merged = merge_into(existing, [{"id": "b", "label": "B", "is_default": True}])
    assert [e["id"] for e in merged if e.get("is_default")] == ["b"]


def test_visible_entries_drop_excluded_and_hidden() -> None:
    models = [
        {"id": "gpt-6-luna", "label": "L"},
        {"id": "gpt-5.6-terra", "label": "T", "hidden": True, "more": True},
        {"id": "gpt-reserve", "label": "R", "hidden": True},
        {"id": "codex-auto-review", "label": "A"},
    ]
    assert [
        e["id"] for e in visible_entries("codex", models, include_hidden=False)
    ] == ["gpt-6-luna"]
    assert [e["id"] for e in visible_entries("codex", models, include_hidden=True)] == [
        "gpt-6-luna",
        "gpt-5.6-terra",
    ]
    # The exclusion list is per agent.
    assert len(visible_entries("opencode", models, include_hidden=True)) == 4
