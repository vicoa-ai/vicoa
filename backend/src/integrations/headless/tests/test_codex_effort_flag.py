"""The Codex wrapper's ``--reasoning-effort``: any plain effort id, nothing else."""

from __future__ import annotations

import argparse

import pytest

from integrations.headless.codex_native import _effort_id


@pytest.mark.parametrize("value", ["low", "xhigh", "max", "ultra"])
def test_takes_any_effort_id(value: str) -> None:
    """Codex adds efforts per model faster than Vicoa ships a list of them."""
    assert _effort_id(value) == value


@pytest.mark.parametrize("value", ["", "High", "max model=x", "-c"])
def test_refuses_anything_else(value: str) -> None:
    """The value lands in ``-c model_reasoning_effort=``; one token only."""
    with pytest.raises(argparse.ArgumentTypeError):
        _effort_id(value)
