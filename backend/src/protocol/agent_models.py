"""The per-machine model list contract: what a machine reports it can run.

A daemon asks each installed agent CLI what it offers (``vicoa/rpc/agent_models.py``)
and a running session reports the same thing from inside the agent; both land in
``machine_agent_models`` and reach the pickers through
``GET /machines/{id}/agent-models``. This module is the one definition of an
entry's shape, shared by the daemon that writes it, the servers process that
stores it and the CLI that reads it back.

An entry is ``{"id", "label"}`` plus optional facts the agent told us:

``efforts``         the effort ids this model accepts, in the agent's order.
                    Absent means unknown (a client falls back to the catalog's
                    agent-level list); an empty list means the model has no
                    effort setting at all.
``default_effort``  the effort the agent itself starts this model on.
``is_default``      the model the agent picks when none is given.
``more``            an older version, or one the agent hides from its own
                    picker. The apps list it with the rest: the daemon puts a
                    family's older versions after its newest model, and hidden
                    models last.
``hidden``          the agent hides it from its own picker. Builds that predate
                    this contract show every entry flat, so the endpoint leaves
                    these out for them.
``family`` /        for an agent whose model ids carry the effort
``family_label`` /  (``gemini-4-hydrogen-high``): the model without it, its
``effort``          label, and the effort this id stands for. A client can show
                    one model with an effort picker and still send the full id.

Only facts go here. Labels for effort ids, permission modes and anything else
a CLI does not report stay in ``protocol/agent_catalog.py``.
"""

from __future__ import annotations

import re
from typing import Any, Iterable, Mapping, Optional

#: Shape of an effort id. The daemon no longer checks efforts against a list it
#: was built with (a CLI release adds them faster than Vicoa ships), only that
#: the value is a plain token: it reaches a CLI flag or a ``-c key=value``
#: override, so nothing that could be read as more than one word gets through.
EFFORT_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")

#: Models an agent lists that are not meant to be picked: its own internal or
#: tooling models. Applied when the endpoint serves a list, so changing it is a
#: backend deploy, not a daemon or app release.
EXCLUDED_MODELS: dict[str, frozenset[str]] = {
    "codex": frozenset({"gpt-reserve", "codex-auto-review"}),
}

_MAX_ID = 256
_MAX_LABEL = 256
_MAX_EFFORTS = 16
_BOOL_FIELDS = ("is_default", "more", "hidden")
_STR_FIELDS = ("family", "family_label")


def is_valid_effort_id(value: object) -> bool:
    return isinstance(value, str) and bool(EFFORT_ID_RE.match(value))


def _clean_str(value: object, limit: int) -> Optional[str]:
    if not isinstance(value, str):
        return None
    text = value.strip()
    return text[:limit] if text else None


def normalize_model_entry(raw: object) -> Optional[dict[str, Any]]:
    """One entry in canonical form, or ``None`` when it has no usable id.

    Unknown keys are dropped and every value is type-checked, so whatever a
    CLI (or an older daemon) sent, the stored row only holds the fields above.
    """
    if not isinstance(raw, Mapping):
        return None
    model_id = _clean_str(raw.get("id"), _MAX_ID)
    if model_id is None:
        return None
    entry: dict[str, Any] = {
        "id": model_id,
        "label": _clean_str(raw.get("label"), _MAX_LABEL) or model_id,
    }
    efforts = raw.get("efforts")
    if isinstance(efforts, list):
        seen: list[str] = []
        for effort in efforts:
            if is_valid_effort_id(effort) and effort not in seen:
                seen.append(effort)
        entry["efforts"] = seen[:_MAX_EFFORTS]
    default_effort = raw.get("default_effort")
    if is_valid_effort_id(default_effort):
        entry["default_effort"] = default_effort
    effort = raw.get("effort")
    if is_valid_effort_id(effort):
        entry["effort"] = effort
    for key in _BOOL_FIELDS:
        if raw.get(key) is True:
            entry[key] = True
    for key in _STR_FIELDS:
        value = _clean_str(raw.get(key), _MAX_LABEL)
        if value is not None:
            entry[key] = value
    return entry


def normalize_model_entries(models: object) -> list[dict[str, Any]]:
    """Canonical entries, first occurrence of each id kept, junk dropped."""
    out: list[dict[str, Any]] = []
    if not isinstance(models, list):
        return out
    seen: set[str] = set()
    for raw in models:
        entry = normalize_model_entry(raw)
        if entry is None or entry["id"] in seen:
            continue
        seen.add(entry["id"])
        out.append(entry)
    return out


def carry_over_fields(
    incoming: list[dict[str, Any]], existing: Iterable[Mapping[str, Any]]
) -> list[dict[str, Any]]:
    """``incoming``, with fields it lacks filled from ``existing`` by id.

    A report that only knows ids and labels (an older wrapper, an ACP session)
    must not erase what a richer source learned about the same model.
    """
    by_id = {str(e.get("id")): e for e in existing if isinstance(e, Mapping)}
    out: list[dict[str, Any]] = []
    for entry in incoming:
        previous = by_id.get(entry["id"])
        if previous is None:
            out.append(entry)
            continue
        merged = dict(entry)
        for key, value in previous.items():
            if key not in merged and key != "label":
                merged[key] = value
        out.append(merged)
    return out


def merge_into(
    existing: list[dict[str, Any]], incoming: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """``existing`` updated by ``incoming``: same order, new ids appended,
    nothing removed.

    Used when the row was written by a probe, which is the authority on what
    the machine has. A session only sees part of it (Codex sessions list no
    hidden models), so its report may add or refresh entries but not drop any.
    When ``incoming`` names a default model, that one is the only default.
    """
    incoming_by_id = {e["id"]: e for e in incoming}
    new_default = next((e["id"] for e in incoming if e.get("is_default")), None)
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for entry in existing:
        update = incoming_by_id.get(entry["id"])
        merged = dict(entry)
        if update is not None:
            merged.update(update)
        if new_default is not None and merged["id"] != new_default:
            merged.pop("is_default", None)
        out.append(merged)
        seen.add(entry["id"])
    for entry in incoming:
        if entry["id"] not in seen:
            out.append(entry)
            seen.add(entry["id"])
    return out


def visible_entries(
    agent: str, models: object, *, include_hidden: bool
) -> list[dict[str, Any]]:
    """What ``GET /machines/{id}/agent-models`` serves for one agent.

    Excluded models never; hidden ones only to a client that asked for them.
    """
    excluded = EXCLUDED_MODELS.get(agent, frozenset())
    out: list[dict[str, Any]] = []
    for entry in normalize_model_entries(models):
        if entry["id"] in excluded:
            continue
        if entry.get("hidden") and not include_hidden:
            continue
        out.append(entry)
    return out
