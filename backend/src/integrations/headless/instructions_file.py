"""Giving an ACP agent its instructions as part of its own system prompt.

ACP has no slot for one (``protocol/system_prompt.py``), but some agents read
instruction files their environment names. The file is ours, one per session, so
nothing is written to the user's project or to the agent's own configuration.

An agent is listed once it was seen to put the file in its system prompt over ACP.
A version that would ignore it must not count, or the agent would run without its
instructions and nothing would show it.
"""

from __future__ import annotations

import json
import os
import re
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, Mapping, Optional, Tuple

from vicoa.machine_state import pid_alive

_Version = Tuple[int, int, int]
_VERSION = re.compile(r"(\d+)\.(\d+)\.(\d+)")


def _opencode_env(file: Path, env: Mapping[str, str]) -> Optional[Dict[str, str]]:
    """Added to the configuration the user may already pass this way."""
    variable = "OPENCODE_CONFIG_CONTENT"
    try:
        config = json.loads(env.get(variable) or "{}")
    except ValueError:
        return None
    listed = config.get("instructions", []) if isinstance(config, dict) else None
    if not isinstance(listed, list):
        return None
    return {variable: json.dumps({**config, "instructions": [*listed, str(file)]})}


def _copilot_env(file: Path, env: Mapping[str, str]) -> Optional[Dict[str, str]]:
    variable = "COPILOT_CUSTOM_INSTRUCTIONS_DIRS"
    folder = str(file.parents[2])
    if "," in folder:  # It separates the folders.
        return None
    given = env.get(variable, "").strip()
    return {variable: f"{given},{folder}" if given else folder}


@dataclass(frozen=True)
class _Reader:
    file: str
    env: Callable[[Path, Mapping[str, str]], Optional[Dict[str, str]]]
    since: _Version
    before: Optional[_Version] = None
    head: str = ""


READERS: Dict[str, _Reader] = {
    # Read again for every request. OpenCode 2 takes no instructions from its
    # configuration.
    "opencode": _Reader(
        file="instructions.md",
        env=_opencode_env,
        since=(0, 0, 0),
        before=(2, 0, 0),
    ),
    # Read when the session opens. 1.0.6 is the first to load every file there.
    "copilot": _Reader(
        file=".github/instructions/vicoa.instructions.md",
        env=_copilot_env,
        since=(1, 0, 6),
        head='---\napplyTo: "**"\n---\n',
    ),
}


@dataclass(frozen=True)
class InstructionsFile:
    folder: Path
    #: What the agent has to be started with to read it.
    env: Dict[str, str]
    _reader: _Reader

    def is_read_by(self, agent_info: Any) -> bool:
        """Whether the agent that answered ``initialize`` is known to."""
        version = agent_info.get("version") if isinstance(agent_info, dict) else None
        match = _VERSION.search(version) if isinstance(version, str) else None
        if match is None:
            return False
        found = (int(match[1]), int(match[2]), int(match[3]))
        before = self._reader.before
        return found >= self._reader.since and (before is None or found < before)

    def remove(self) -> None:
        shutil.rmtree(self.folder, ignore_errors=True)


def write_instructions_file(
    agent: str, session_id: str, text: str, env: Mapping[str, str]
) -> Optional[InstructionsFile]:
    """None for an agent that can't be pointed at one. ``env`` is what it would be
    started with otherwise."""
    reader = READERS.get(agent)
    if reader is None or not text.strip():
        return None
    # One per process: when a session changes hands, two are up for a moment.
    folder = Path.home() / ".vicoa" / "instructions" / f"{session_id}.{os.getpid()}"
    file = folder / reader.file
    added = reader.env(file, env)
    if added is None:
        return None
    _remove_left_behind(folder.parent)
    file.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    # Only for this user: it holds the agent's memory.
    with open(file, "w", encoding="utf-8", opener=_private) as out:
        out.write(f"{reader.head}{text.strip()}\n")
    return InstructionsFile(folder, added, reader)


def _remove_left_behind(root: Path) -> None:
    """The folders of processes that were killed."""
    for folder in root.glob("*.*"):
        pid = folder.suffix[1:]
        if pid.isdigit() and not pid_alive(int(pid)):
            shutil.rmtree(folder, ignore_errors=True)


def _private(path: str, flags: int) -> int:
    return os.open(path, flags, 0o600)
