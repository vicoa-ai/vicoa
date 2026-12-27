"""Codex's own shells are told where the session's ``vicoa`` is."""

from __future__ import annotations

import os
import sys
from typing import Any

import pytest

from integrations.headless import codex_native


class _Runner:
    command: list[str] | None = None

    def __init__(self, **kwargs: Any) -> None:
        _Runner.command = kwargs["codex_binary_command"]

    async def run(self) -> int:
        return 0


@pytest.mark.skipif(os.name == "nt", reason="zsh and bash only")
def test_the_launch_command_sets_it_as_toml(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(codex_native, "CodexNativeRunner", _Runner)
    monkeypatch.setattr(codex_native, "setup_logging", lambda *_, **__: None)
    monkeypatch.setattr(
        codex_native, "codex_shell_env", lambda _: {"ZDOTDIR": '/a b/"c"'}
    )
    monkeypatch.setattr(
        sys, "argv", ["codex", "--api-key", "k", "--codex-binary", "/bin/codex"]
    )

    assert codex_native.main() == 0

    assert _Runner.command == [
        "/bin/codex",
        "app-server",
        "-c",
        'shell_environment_policy.set.ZDOTDIR="/a b/\\"c\\""',
    ]
