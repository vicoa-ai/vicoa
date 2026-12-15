from __future__ import annotations

from pathlib import Path
from typing import Callable
from unittest.mock import MagicMock

import pytest

from integrations.headless import command_index
from integrations.headless.acp_base import ACPWrapperBase, ACPWrapperConfig
from integrations.headless.command_index import load_agent_commands
from integrations.headless.generic_acp import (
    GENERIC_ACP_AGENTS,
    GenericACPConfig,
    GenericACPWrapper,
    build_effective_acp_agents,
)
from integrations.headless.opencode_acp import OpenCodeACPConfig, OpenCodeACPWrapper
from integrations.headless.pi_family.protocol import ReadyGate
from integrations.headless.pi_family.session import PiRuntimeSession
from integrations.headless.pi_family.spec import PI_FAMILY_AGENTS


_PROVIDERS = build_effective_acp_agents(
    {
        "my-claude": {"extends": "acp", "label": "Claude", "command": ["alpha", "acp"]},
    }
)


def _names(*names: str) -> list[dict[str, str]]:
    return [{"name": name, "description": f"Run {name}"} for name in names]


def _saved(agent_id: str, folder: Path) -> list[str]:
    return sorted(load_agent_commands(agent_id, str(folder)))


def _acp_wrapper(wrapper_class: type, config: ACPWrapperConfig) -> ACPWrapperBase:
    wrapper = wrapper_class.__new__(wrapper_class)
    wrapper.config = config
    wrapper.vicoa_client = MagicMock()
    wrapper.available_commands = []
    wrapper._last_saved_commands = None
    wrapper.log = MagicMock()
    return wrapper


def _generic(agent_id: str) -> Callable[[Path], ACPWrapperBase]:
    spec = {**GENERIC_ACP_AGENTS, **_PROVIDERS}[agent_id]

    def build(project: Path) -> ACPWrapperBase:
        config = GenericACPConfig(
            spec,
            api_key="test-key",
            base_url="http://localhost:8080",
            agent_instance_id="inst-1",
            project_path=str(project),
        )
        return _acp_wrapper(GenericACPWrapper, config)

    return build


def _opencode(project: Path) -> ACPWrapperBase:
    config = OpenCodeACPConfig(
        api_key="test-key",
        base_url="http://localhost:8080",
        agent_instance_id="inst-1",
        project_path=str(project),
    )
    return _acp_wrapper(OpenCodeACPWrapper, config)


def _announce(wrapper: ACPWrapperBase, *names: str) -> None:
    wrapper._handle_session_update(
        {
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": _names(*names),
            }
        }
    )


def _pi_session(agent_id: str, project: Path) -> PiRuntimeSession:
    return PiRuntimeSession(
        vicoa_client=MagicMock(),
        instance_id="inst-1",
        cwd=str(project),
        transport=MagicMock(),
        spec=PI_FAMILY_AGENTS[agent_id],
        ready_gate=ReadyGate(),
        agent_type=PI_FAMILY_AGENTS[agent_id].display_name,
    )


async def _announce_pi(
    session: PiRuntimeSession, commands: list[dict[str, str]] | None
) -> None:
    await session._dispatch_event(
        {"type": "available_commands_update", "commands": commands}
    )


@pytest.mark.parametrize(
    ("agent_id", "build"),
    [
        ("copilot", _generic("copilot")),
        ("opencode", _opencode),
        ("my-claude", _generic("my-claude")),
    ],
)
def test_an_acp_session_saves_its_list_under_its_agent_id(
    tmp_path: Path, agent_id: str, build: Callable[[Path], ACPWrapperBase]
) -> None:
    wrapper = build(tmp_path)

    _announce(wrapper, "review", "compact")
    assert load_agent_commands(agent_id, str(tmp_path)) == {
        "review": {"description": "Run review", "kind": "command"},
        "compact": {"description": "Run compact", "kind": "command"},
    }

    _announce(wrapper, "plan")
    assert _saved(agent_id, tmp_path) == ["plan"]
    wrapper.vicoa_client.sync_commands.assert_not_called()


@pytest.mark.parametrize("agent_id", ["pi", "omp"])
async def test_a_pi_family_session_saves_its_list_under_its_agent_id(
    tmp_path: Path, agent_id: str
) -> None:
    session = _pi_session(agent_id, tmp_path)

    await _announce_pi(session, _names("review", "compact"))
    assert _saved(agent_id, tmp_path) == ["compact", "review"]

    await _announce_pi(session, _names("plan"))
    assert _saved(agent_id, tmp_path) == ["plan"]
    session.vicoa_client.sync_commands.assert_not_called()


async def test_an_empty_list_replaces_the_one_an_earlier_session_saved(
    tmp_path: Path,
) -> None:
    _announce(_generic("copilot")(tmp_path), "review")
    _announce(_generic("copilot")(tmp_path))
    assert _saved("copilot", tmp_path) == []

    await _announce_pi(_pi_session("pi", tmp_path), _names("review"))
    later = _pi_session("pi", tmp_path)
    await _announce_pi(later, None)
    assert _saved("pi", tmp_path) == ["review"]
    await _announce_pi(later, [])
    assert _saved("pi", tmp_path) == []


async def test_a_folder_that_cannot_be_written_costs_a_log_line(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    blocked = tmp_path / "a-file"
    blocked.write_text("", encoding="utf-8")
    wrapper = _generic("copilot")(tmp_path)
    session = _pi_session("pi", tmp_path)

    with monkeypatch.context() as patch:
        patch.setattr(command_index, "saved_commands_dir", lambda: blocked / "lists")
        _announce(wrapper, "review")
        await _announce_pi(session, _names("review"))
    assert "saving the slash commands failed" in wrapper.log.call_args.args[0]
    assert "saving the slash commands failed" in caplog.text

    _announce(wrapper, "review")
    await _announce_pi(session, _names("review"))
    assert _saved("copilot", tmp_path) == ["review"]
    assert _saved("pi", tmp_path) == ["review"]
