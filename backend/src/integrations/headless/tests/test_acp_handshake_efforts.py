"""Reading an agent's effort choices out of an ACP session/new result."""

from __future__ import annotations

from integrations.headless.acp_handshake import (
    session_current_model,
    session_efforts,
    thought_level_efforts,
)


def test_flat_options_keep_order_and_drop_default() -> None:
    option = {
        "category": "thought_level",
        "options": [
            {"value": "default", "name": "Default"},
            {"value": "low", "name": "Low"},
            {"value": "high", "name": "High"},
            {"value": "max", "name": "Max"},
        ],
    }
    assert thought_level_efforts(option) == ["low", "high", "max"]


def test_grouped_options_are_flattened() -> None:
    option = {
        "category": "thought_level",
        "options": [
            {"group": "a", "name": "A", "options": [{"value": "low"}]},
            {"group": "b", "name": "B", "options": [{"value": "high"}]},
        ],
    }
    assert thought_level_efforts(option) == ["low", "high"]


def test_values_that_are_not_effort_ids_are_dropped() -> None:
    option = {
        "options": [
            {"value": "High Effort"},
            {"value": "medium"},
            {"value": 3},
            {"value": "medium"},
        ]
    }
    assert thought_level_efforts(option) == ["medium"]


def test_session_efforts_reads_the_thought_level_option() -> None:
    result = {
        "configOptions": [
            {"id": "model", "category": "model", "currentValue": "x"},
            {
                "id": "effort",
                "category": "thought_level",
                "currentValue": "medium",
                "options": [{"value": "low"}, {"value": "medium"}],
            },
        ]
    }
    assert session_efforts(result) == (["low", "medium"], "medium")


def test_session_efforts_without_option() -> None:
    assert session_efforts({"configOptions": []}) == ([], None)
    assert session_efforts({}) == ([], None)


def test_session_efforts_current_outside_choices_is_dropped() -> None:
    result = {
        "configOptions": [
            {
                "category": "thought_level",
                "currentValue": "default",
                "options": [{"value": "default"}, {"value": "high"}],
            }
        ]
    }
    assert session_efforts(result) == (["high"], None)


def test_current_model_from_models_or_config_option() -> None:
    assert session_current_model({"models": {"currentModelId": "fast"}}) == "fast"
    assert (
        session_current_model(
            {"configOptions": [{"category": "model", "currentValue": "smart"}]}
        )
        == "smart"
    )
    assert session_current_model({}) is None
