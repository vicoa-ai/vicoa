"""Unit tests for the machine_agent_models write-on-change cache logic.

Exercises ``upsert_machine_agent_models`` against a mock session so the
decision logic (insert / skip-unchanged / update / skip-empty / normalize, and
who wins between a daemon probe and a session report) is covered without a
database.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock
from uuid import uuid4

from protocol.agent_models import normalize_model_entries as _normalize_agent_models
from shared.database import MachineAgentModels
from servers.shared.db.queries import (
    _agent_models_hash,
    upsert_machine_agent_models,
)

_MODELS = [
    {"id": "opencode/big-pickle", "label": "Big Pickle"},
    {"id": "opencode/deepseek", "label": "DeepSeek"},
]
_MID = uuid4()
_UID = uuid4()
_AGENT = "opencode"


def _call(db: MagicMock, models: object, probe: object = None) -> bool:
    return upsert_machine_agent_models(
        db,
        machine_id=_MID,
        agent_type=_AGENT,
        user_id=_UID,
        models=models,
        probe=probe,
    )


class _Row:
    """A stored row: plain attributes, so an unset column reads as None
    rather than as a truthy mock."""

    def __init__(
        self,
        models: list[dict[str, Any]] | None = None,
        modes: list[dict[str, Any]] | None = None,
        probe: dict[str, Any] | None = None,
        models_hash: str = "stale",
    ) -> None:
        self.models = models
        self.modes = modes
        self.probe = probe
        self.models_hash = models_hash
        self.user_id = _UID


def test_inserts_when_absent() -> None:
    db = MagicMock()
    db.get.return_value = None
    assert _call(db, _MODELS) is True
    db.add.assert_called_once()
    added = db.add.call_args.args[0]
    assert isinstance(added, MachineAgentModels)
    assert added.machine_id == _MID
    assert added.agent_type == _AGENT
    assert added.user_id == _UID
    assert added.models == _normalize_agent_models(_MODELS)


def test_skips_when_unchanged() -> None:
    """The common case: same list across sessions -> no write."""
    db = MagicMock()
    existing = _Row(
        models=_MODELS,
        models_hash=_agent_models_hash(_normalize_agent_models(_MODELS)),
    )
    db.get.return_value = existing
    assert _call(db, _MODELS) is False
    db.add.assert_not_called()


def test_updates_when_changed() -> None:
    db = MagicMock()
    existing = _Row(models=[{"id": "old", "label": "Old"}])
    db.get.return_value = existing
    assert _call(db, _MODELS) is True
    db.add.assert_not_called()  # in-place update, not insert
    assert existing.models == _normalize_agent_models(_MODELS)
    assert existing.models_hash == _agent_models_hash(_normalize_agent_models(_MODELS))


def test_skips_empty_never_clobbers() -> None:
    """An empty/missing list must not overwrite a known-good cached list."""
    db = MagicMock()
    assert _call(db, []) is False
    assert _call(db, None) is False
    db.get.assert_not_called()
    db.add.assert_not_called()


def test_normalizes_and_drops_junk() -> None:
    db = MagicMock()
    db.get.return_value = None
    messy = [
        {"id": "a", "label": "A"},
        {"label": "no id"},  # dropped (no id)
        "junk",  # dropped (not a dict)
        {"id": "b"},  # label defaults to id
    ]
    _call(db, messy)
    added = db.add.call_args.args[0]
    assert added.models == [{"id": "a", "label": "A"}, {"id": "b", "label": "b"}]


# --- modes (agent-integration-followups §2b step 3) --------------------------

_MODES = [{"id": "build", "label": "Build"}, {"id": "plan", "label": "Plan"}]


def _call_with_modes(db: MagicMock, models: object, modes: object) -> bool:
    return upsert_machine_agent_models(
        db, machine_id=_MID, agent_type=_AGENT, user_id=_UID, models=models, modes=modes
    )


def test_inserts_modes_alongside_models() -> None:
    db = MagicMock()
    db.get.return_value = None
    assert _call_with_modes(db, _MODELS, _MODES) is True
    added = db.add.call_args.args[0]
    assert added.modes == _MODES
    # Hash covers both lists: the same models with different modes is a change.
    assert added.models_hash != _agent_models_hash(_normalize_agent_models(_MODELS))
    assert added.models_hash == _agent_models_hash(
        _normalize_agent_models(_MODELS), _MODES
    )


def test_models_only_report_keeps_cached_modes() -> None:
    """An older wrapper (or a probe of an agent with no mode switching) reports
    models only; it must not erase modes a previous probe stored."""
    db = MagicMock()
    existing = _Row(modes=_MODES)
    db.get.return_value = existing
    assert _call(db, _MODELS) is True
    assert existing.modes == _MODES
    assert existing.models_hash == _agent_models_hash(
        _normalize_agent_models(_MODELS), _MODES
    )


def test_unchanged_models_and_modes_do_not_rewrite() -> None:
    db = MagicMock()
    existing = _Row(
        models=_MODELS,
        modes=_MODES,
        models_hash=_agent_models_hash(_normalize_agent_models(_MODELS), _MODES),
    )
    db.get.return_value = existing
    assert _call_with_modes(db, _MODELS, _MODES) is False
    assert _call(db, _MODELS) is False  # models-only report, same content


def test_legacy_row_without_modes_hashes_as_before() -> None:
    """Rows written before the column existed carry modes=None; a models-only
    report must still compare equal to their pre-existing hash."""
    db = MagicMock()
    existing = _Row(
        models=_MODELS,
        models_hash=_agent_models_hash(_normalize_agent_models(_MODELS)),
    )
    db.get.return_value = existing
    assert _call(db, _MODELS) is False


def test_new_modes_replace_old_ones() -> None:
    db = MagicMock()
    existing = _Row(
        models=_MODELS,
        modes=_MODES,
        models_hash=_agent_models_hash(_normalize_agent_models(_MODELS), _MODES),
    )
    db.get.return_value = existing
    new_modes = [{"id": "plan", "label": "Plan"}]
    assert _call_with_modes(db, _MODELS, new_modes) is True
    assert existing.modes == new_modes


# --- probe vs session report -------------------------------------------------

_PROBE = {
    "source": "probe",
    "fingerprint": "abc123",
    "probed_at": "2026-12-11T00:00:00Z",
}
_RICH = [
    {
        "id": "gpt-6-luna",
        "label": "GPT-6 Luna",
        "efforts": ["low", "medium", "high", "max"],
        "default_effort": "medium",
        "is_default": True,
    },
    {
        "id": "gpt-5.6-terra",
        "label": "GPT-5.6 Terra",
        "efforts": ["low", "high"],
        "hidden": True,
        "more": True,
    },
]


def test_rich_fields_survive_normalization() -> None:
    db = MagicMock()
    db.get.return_value = None
    _call(db, _RICH, probe=_PROBE)
    added = db.add.call_args.args[0]
    assert added.models == _RICH
    assert added.probe == _PROBE


def test_probe_replaces_the_list() -> None:
    """A probe asked the CLI itself: a model it no longer lists goes."""
    db = MagicMock()
    existing = _Row(models=[{"id": "retired", "label": "Retired"}, *_RICH])
    db.get.return_value = existing
    assert _call(db, _RICH[:1], probe=_PROBE) is True
    assert [m["id"] for m in existing.models] == ["gpt-6-luna"]
    assert existing.probe == _PROBE


def test_session_report_after_probe_only_adds() -> None:
    """A Codex session lists no hidden models; its report must not drop the
    hidden ones the probe stored, and a model it newly sees is appended."""
    db = MagicMock()
    existing = _Row(models=_RICH, probe=_PROBE)
    db.get.return_value = existing
    session = [
        {"id": "gpt-6-luna", "label": "GPT-6 Luna (new name)"},
        {"id": "gpt-6-sol", "label": "GPT-6 Sol"},
    ]
    assert _call(db, session) is True
    ids = [m["id"] for m in existing.models]
    assert ids == ["gpt-6-luna", "gpt-5.6-terra", "gpt-6-sol"]
    luna = existing.models[0]
    assert luna["label"] == "GPT-6 Luna (new name)"
    assert luna["efforts"] == ["low", "medium", "high", "max"]  # kept
    assert existing.probe == _PROBE  # still the probe's row


def test_session_report_moves_the_default() -> None:
    db = MagicMock()
    existing = _Row(models=_RICH, probe=_PROBE)
    db.get.return_value = existing
    _call(db, [{"id": "gpt-5.6-terra", "label": "Terra", "is_default": True}])
    defaults = [m["id"] for m in existing.models if m.get("is_default")]
    assert defaults == ["gpt-5.6-terra"]


def test_plain_report_keeps_fields_it_lacks() -> None:
    """Without a probe, a report replaces the list but an id-and-label entry
    keeps the efforts a richer report stored for the same id."""
    db = MagicMock()
    existing = _Row(models=_RICH)
    db.get.return_value = existing
    assert _call(db, [{"id": "gpt-6-luna", "label": "Luna"}]) is True
    assert existing.models == [
        {
            "id": "gpt-6-luna",
            "label": "Luna",
            "efforts": ["low", "medium", "high", "max"],
            "default_effort": "medium",
            "is_default": True,
        }
    ]


def test_same_probe_with_new_timestamp_is_not_a_write() -> None:
    """A daemon restart re-reads an unchanged CLI: same fingerprint, same list."""
    db = MagicMock()
    normalized = _normalize_agent_models(_RICH)
    existing = _Row(
        models=normalized,
        probe=_PROBE,
        models_hash=_agent_models_hash(normalized),
    )
    db.get.return_value = existing
    later = {**_PROBE, "probed_at": "2026-12-12T00:00:00Z"}
    assert _call(db, _RICH, probe=later) is False


def test_new_fingerprint_with_same_list_is_recorded() -> None:
    db = MagicMock()
    normalized = _normalize_agent_models(_RICH)
    existing = _Row(
        models=normalized,
        probe=_PROBE,
        models_hash=_agent_models_hash(normalized),
    )
    db.get.return_value = existing
    updated_cli = {**_PROBE, "fingerprint": "def456"}
    assert _call(db, _RICH, probe=updated_cli) is True
    assert existing.probe == updated_cli


def test_junk_fields_are_dropped() -> None:
    db = MagicMock()
    db.get.return_value = None
    _call(
        db,
        [
            {
                "id": "m",
                "label": "M",
                "efforts": ["high", "high", "rm -rf", 3, "Low"],
                "default_effort": "--yolo",
                "is_default": "yes",
                "price": 3,
            }
        ],
    )
    added = db.add.call_args.args[0]
    assert added.models == [{"id": "m", "label": "M", "efforts": ["high"]}]
