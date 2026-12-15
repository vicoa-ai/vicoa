"""The slash commands an agent announces, and the copy of them on this machine.

Only the running agent knows this list, but the daemon also answers the
composer's ``/`` menu (``scan-commands``) with no session open, so the wrapper
saves it here for the daemon to read.

The shape is ACP's ``AvailableCommand``::

    {"name": "review", "description": "...", "input": {"hint": "<pr-number>"}}

The Pi family speaks the same frame with one extension, measured and not
modelled by the ACP schema — nested subcommands, which are flattened into
``parent:child`` entries so a flat picker can still reach them::

    {"name": "security", "description": "...", "source": "builtin",
     "input": {"hint": "<plan|scan|status>"},
     "subcommands": [{"name": "plan", "description": "Create a scan plan"}]}

Lives here rather than under ``pi_family/`` because the frame originates in the
ACP spec: the generic ACP wrapper and both Pi-family agents share this builder.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Dict, List

from vicoa.utils import get_git_identity


#: Guard against a pathological command list ballooning the RPC reply. The
#: real lists run to a few dozen; an operator with many skills was measured at
#: 76. This is a sanity ceiling, not a product limit.
MAX_COMMANDS = 500


#: Agents cut long descriptions by UTF-16 units, which can split an emoji and
#: leave half of it: text that can't be sent as UTF-8.
_HALF_CHARACTER = re.compile("[\ud800-\udfff]")


def _as_dict(value: Any) -> Dict[str, Any]:
    """``value`` when it is a mapping, else ``{}``."""
    return dict(value) if isinstance(value, Mapping) else {}


def _as_list(value: Any) -> List[Any]:
    """``value`` when it is a non-string sequence, else ``[]``."""
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes)):
        return list(value)
    return []


def _as_str(value: Any) -> str:
    return value if isinstance(value, str) else ""


def build_command_index(commands: Any) -> Dict[str, Dict[str, str]]:
    """``{name: {"description": str}}`` for the commands an agent announced.

    Names are stored without a leading ``/`` to match what
    ``scan_agent_commands`` produces for the other agents.
    """
    index: Dict[str, Dict[str, str]] = {}
    for entry in _as_list(commands):
        command = _as_dict(entry)
        name = _as_str(command.get("name")).lstrip("/")
        if not name:
            continue
        description = _as_str(command.get("description"))
        hint = _as_str(_as_dict(command.get("input")).get("hint"))
        if hint:
            description = f"{description} {hint}".strip()
        index[name] = {"description": description}
        for sub in _as_list(command.get("subcommands")):
            sub_command = _as_dict(sub)
            sub_name = _as_str(sub_command.get("name")).lstrip("/")
            if not sub_name:
                continue
            index[f"{name}:{sub_name}"] = {
                "description": _as_str(sub_command.get("description"))
            }
        if len(index) >= MAX_COMMANDS:
            break
    return index


def saved_commands_dir() -> Path:
    return Path.home() / ".vicoa" / "agent_commands"


def _saved_commands_path(agent_id: str, project: str) -> Path:
    key = json.dumps([agent_id, project]).encode("ascii")
    return saved_commands_dir() / f"{hashlib.sha256(key).hexdigest()}.json"


def _main_checkout_or_folder(folder: str) -> str:
    resolved = os.path.realpath(os.path.expanduser(folder))
    repo_root, _remote = get_git_identity(resolved)
    return repo_root or resolved


def save_agent_commands(
    agent_id: str, folder: str, commands: Mapping[str, Mapping[str, str]]
) -> None:
    """Raises ``OSError`` when the list can't be written; the earlier one then stays."""
    project = _main_checkout_or_folder(folder)
    path = _saved_commands_path(agent_id, project)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".vicoa-tmp-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump({"agent": agent_id, "project": project, "commands": commands}, fh)
        os.replace(tmp, path)
    except OSError:
        os.unlink(tmp)
        raise


def _sendable(text: str) -> str:
    return _HALF_CHARACTER.sub("\ufffd", text)


def load_agent_commands(agent_id: str, folder: str) -> Dict[str, Dict[str, str]]:
    """Shaped like ``scan_agent_commands``'s result; empty when no readable list is
    saved."""
    path = _saved_commands_path(agent_id, _main_checkout_or_folder(folder))
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    commands = _as_dict(_as_dict(saved).get("commands"))
    return {
        _sendable(name): {
            "description": _sendable(_as_str(_as_dict(details).get("description"))),
            "kind": "command",
        }
        for name, details in commands.items()
    }


__all__ = [
    "MAX_COMMANDS",
    "build_command_index",
    "load_agent_commands",
    "save_agent_commands",
    "saved_commands_dir",
]
