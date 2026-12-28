"""An ACP agent's instructions in its own system prompt."""

from __future__ import annotations

import json
import os
import stat
from pathlib import Path
from typing import Any, Callable, Dict
from unittest.mock import MagicMock

import pytest

from integrations.headless.instructions_file import (
    InstructionsFile,
    write_instructions_file,
)
from integrations.headless.run_with import RunWith
from test_acp_base_protocol import _build_wrapper

_VARIABLES = {
    "opencode": "OPENCODE_CONFIG_CONTENT",
    "copilot": "COPILOT_CUSTOM_INSTRUCTIONS_DIRS",
}


@pytest.fixture(autouse=True)
def home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    for variable in _VARIABLES.values():
        monkeypatch.delenv(variable, raising=False)
    return tmp_path


def _write(agent: str, env: Dict[str, str] | None = None) -> InstructionsFile:
    written = write_instructions_file(agent, "sess-1", "Be brief.", env or {})
    assert written is not None
    return written


def _named_in(written: InstructionsFile) -> Path:
    if _VARIABLES["opencode"] in written.env:
        config = json.loads(written.env[_VARIABLES["opencode"]])
        return Path(config["instructions"][-1])
    folder = Path(written.env[_VARIABLES["copilot"]].split(",")[-1])
    return folder / ".github" / "instructions" / "vicoa.instructions.md"


@pytest.mark.parametrize("agent", ["opencode", "copilot"])
def test_only_the_user_can_read_it_and_it_goes_with_the_agent(agent: str) -> None:
    written = _write(agent)
    file = _named_in(written)
    assert "Be brief." in file.read_text()
    if os.name != "nt":
        assert stat.S_IMODE(file.stat().st_mode) == 0o600

    written.remove()

    assert not written.folder.exists()


def test_what_the_user_passes_the_same_way_is_kept() -> None:
    given = {"model": "x", "instructions": ["own.md"]}
    opencode = _write("opencode", {_VARIABLES["opencode"]: json.dumps(given)})
    config = json.loads(opencode.env[_VARIABLES["opencode"]])
    assert config["model"] == "x"
    assert config["instructions"][0] == "own.md" and len(config["instructions"]) == 2

    copilot = _write("copilot", {_VARIABLES["copilot"]: "/own"})
    assert copilot.env[_VARIABLES["copilot"]] == f"/own,{copilot.folder}"


@pytest.mark.parametrize(
    ("agent", "env"),
    [
        ("cursor", {}),
        ("opencode", {_VARIABLES["opencode"]: "{ // a comment\n}"}),
        ("opencode", {_VARIABLES["opencode"]: '{"instructions": "own.md"}'}),
    ],
)
def test_an_agent_that_cannot_be_pointed_at_it(
    agent: str, env: Dict[str, str], home: Path
) -> None:
    assert write_instructions_file(agent, "sess-1", "Be brief.", env) is None
    assert not (home / ".vicoa").exists()


@pytest.mark.parametrize(
    ("agent", "version", "reads"),
    [
        ("opencode", "1.19.6", True),
        ("opencode", "2.0.16", False),
        ("opencode", None, False),
        ("copilot", "1.0.83", True),
        ("copilot", "1.0.5", False),
    ],
)
def test_which_versions_read_it(agent: str, version: str | None, reads: bool) -> None:
    assert _write(agent).is_read_by({"version": version}) is reads


def test_what_a_killed_process_left_is_cleaned_up(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = home / ".vicoa" / "instructions"
    for pid in (11, 12):
        (root / f"sess-0.{pid}").mkdir(parents=True)
    monkeypatch.setattr(
        "integrations.headless.instructions_file.pid_alive", lambda pid: pid == 12
    )

    written = _write("opencode")

    assert {folder.name for folder in root.iterdir()} == {
        "sess-0.12",
        written.folder.name,
    }


# ----- in the runner -----


@pytest.fixture
def start(monkeypatch: pytest.MonkeyPatch) -> Callable[..., Any]:
    def bring_up(version: str, client: MagicMock | None = None) -> Any:
        engine = MagicMock()
        engine.send_request.return_value.result = {
            "protocolVersion": 1,
            "agentInfo": {"name": "OpenCode", "version": version},
        }
        started = MagicMock(return_value=engine)
        monkeypatch.setattr("integrations.headless.acp_base.ACPClient", started)
        wrapper = _build_wrapper(vicoa_client=client)
        wrapper.config.agent_instance_id = "sess-1"
        wrapper.config.project_path = os.path.expanduser("~/vicoa/agents/scout")
        wrapper.config.system_prompt = "Be brief."
        monkeypatch.setattr(wrapper, "_session_config_agent_id", lambda: "opencode")
        wrapper._start_acp_client()
        wrapper._initialize_acp_session()
        wrapper.started_with = started.call_args.kwargs["env"]
        return wrapper

    return bring_up


def _text(wrapper: Any, message: str) -> str:
    [block] = wrapper._build_prompt_blocks(message, ())
    return block["text"]


def test_a_message_goes_without_them(start: Callable[..., Any]) -> None:
    wrapper = start("1.19.6")

    assert _VARIABLES["opencode"] in wrapper.started_with
    assert _text(wrapper, "go on") == "go on"


def test_every_message_brings_them_when_the_agent_reads_no_file(
    start: Callable[..., Any], home: Path
) -> None:
    wrapper = start("2.0.16")

    assert _text(wrapper, "go on").startswith("Be brief.")
    assert not list((home / ".vicoa" / "instructions").iterdir())


def test_what_changed_goes_ahead_of_one_message(start: Callable[..., Any]) -> None:
    client = MagicMock()
    client.memory_changes.return_value = "Added: Short."
    wrapper = start("1.19.6", client)

    wrapper._apply_run_with(RunWith(memory_since=3))

    client.memory_changes.assert_called_once_with("sess-1", 3)
    told = wrapper._handoff.prepend_history("go on")
    assert "Added: Short." in told and told.endswith("go on")
    assert wrapper._handoff.prepend_history("thanks") == "thanks"


def test_a_drop_in_what_the_conversation_takes_up_is_a_compaction(
    start: Callable[..., Any],
) -> None:
    wrapper = start("1.19.6")

    for used in (60_000, 58_000):
        wrapper._notice_compaction(used)
    assert wrapper._run_with.take_for_turn("m1") is None

    wrapper._notice_compaction(9_000)
    assert wrapper._run_with.take_for_turn("m2") == RunWith(new_instructions=True)
