"""The ``session_config`` of an imported session.

The composer shows it and Resume sends it back to the agent, so it may only hold what
Vicoa offers for the machine. Anything else the agent recorded falls back to what a new
session starts on, by the rules of ``reconcileAgainst`` in
``apps/web/lib/agent-catalog.ts``.
"""

from __future__ import annotations

import re
from typing import Any, Iterable, Mapping

from protocol.agent_catalog import AGENT_CATALOG
from protocol.agent_models import normalize_model_entries

_ASKING_MODE = "default"

#: Low to high, as in ``EFFORT_RANK`` in ``agent-catalog.ts``.
_EFFORTS = ("off", "none", "minimal", "low", "medium", "high", "xhigh", "ultra", "max")

#: ``claude-haiku-4-5-20251001``: Claude records the dated id, the lists hold
#: the undated one.
_DATE_SUFFIX_RE = re.compile(r"-20\d{6}$")


def effort_key(agent: str) -> str:
    return "reasoning_effort" if agent == "codex" else "thinking_effort"


def _default_of(entries: Iterable[Mapping[str, Any]]) -> Mapping[str, Any] | None:
    listed = list(entries)
    return next(
        (e for e in listed if e.get("is_default")), listed[0] if listed else None
    )


def _by_id(
    entries: Iterable[Mapping[str, Any]], wanted: str
) -> Mapping[str, Any] | None:
    return next((e for e in entries if e.get("id") == wanted), None)


def _nearest_effort(wanted: str, offered: list[str]) -> str | None:
    if wanted in offered or not offered:
        return wanted if offered else None
    ranked = [effort for effort in offered if effort in _EFFORTS]
    if wanted not in _EFFORTS or not ranked:
        return offered[0]
    target = _EFFORTS.index(wanted)
    return min(
        ranked,
        key=lambda effort: (
            abs(_EFFORTS.index(effort) - target),
            _EFFORTS.index(effort),
        ),
    )


def settle_recorded_config(
    agent: str, recorded: Mapping[str, Any], machine_models: object
) -> dict[str, Any]:
    """``machine_models`` is the machine's own list for the agent
    (``MachineAgentModels.models``), ``None`` when it hasn't reported one."""
    catalog = _by_id(AGENT_CATALOG["agents"], agent) or {}
    config: dict[str, Any] = {"agent": agent}

    reported = normalize_model_entries(machine_models)
    models: list[Mapping[str, Any]] = [*(reported or catalog.get("models") or [])]
    model_id = _model_id(
        recorded.get("model"), models, listed_by_machine=bool(reported)
    )
    model = _by_id(models, model_id) if model_id else None
    if model_id is None:
        model = _default_of(models)
        model_id = str(model["id"]) if model else None
    if model_id:
        config["model"] = model_id

    key = effort_key(agent)
    efforts = catalog.get(f"{key}s") or []
    known = model.get("efforts") if model else None
    offered: list[str] = [str(e["id"]) for e in efforts] if known is None else known
    effort = recorded.get(key)
    # OpenCode's variants differ per model, so the catalog lists none. The
    # agent skips a variant its model doesn't have.
    unlisted = known is None and not efforts
    if not isinstance(effort, str) or (effort not in offered and not unlisted):
        default = _default_of(efforts)
        starts_on = (model or {}).get("default_effort") or (default or {}).get("id")
        effort = _nearest_effort(str(starts_on), offered) if starts_on else None
    if effort:
        config[key] = effort

    modes = catalog.get("permission_modes") or []
    mode = recorded.get("permission_mode")
    if not isinstance(mode, str) or not mode:
        default = _default_of(modes)
        mode = default.get("id") if default else None
    elif _by_id(modes, mode) is None:
        mode = _ASKING_MODE
    if mode:
        config["permission_mode"] = mode

    # One of the user's own OpenCode agents isn't offered in Vicoa, so a session that
    # ran with one starts on the default.
    agent_modes = catalog.get("modes") or []
    recorded_mode = recorded.get("opencode_mode")
    agent_mode = (
        _by_id(agent_modes, recorded_mode) if isinstance(recorded_mode, str) else None
    ) or _default_of(agent_modes)
    if agent_mode:
        config["opencode_mode"] = agent_mode["id"]
    return config


def _model_id(
    recorded: object, models: list[Mapping[str, Any]], *, listed_by_machine: bool
) -> str | None:
    """The recorded model as the lists name it, ``None`` for the default.

    A model missing from the machine's own list is one it no longer offers.
    Without that list there is only the catalog, which is behind on new models,
    so an id it doesn't know is kept.
    """
    if not isinstance(recorded, str) or not recorded:
        return None
    for candidate in (recorded, _DATE_SUFFIX_RE.sub("", recorded)):
        if _by_id(models, candidate) is not None:
            return candidate
    return None if listed_by_machine else recorded
