"""The ``vicoa`` command an agent runs is the one its daemon came from.

Agents call ``vicoa`` to message other sessions and update tasks. The one a
login shell finds may be missing or from another install, so sessions get this
install's own command first on PATH.
"""

import hashlib
import logging
import os
import sys
from pathlib import Path

logger = logging.getLogger(__name__)

LINK_ROOT = Path.home() / ".vicoa" / "bin"


def _own_command() -> Path | None:
    executable = Path(sys.executable)
    if getattr(sys, "frozen", False):
        return executable if executable.stem == "vicoa" else None
    script = executable.with_name("vicoa.exe" if os.name == "nt" else "vicoa")
    return script if script.is_file() else None


def own_command_dir() -> str | None:
    """A directory holding this install's ``vicoa``, or None if it has none.

    A packaged build's own directory will do. For a Python install that
    directory holds ``python`` too, which would shadow the user's, so the
    command is linked from a directory of its own.
    """
    command = _own_command()
    if command is None:
        return None
    if getattr(sys, "frozen", False):
        return str(command.parent)
    directory = LINK_ROOT / hashlib.sha256(str(command).encode()).hexdigest()[:12]
    link = directory / command.name
    try:
        directory.mkdir(parents=True, exist_ok=True)
        if not link.exists():
            link.unlink(missing_ok=True)
            link.symlink_to(command)
    except OSError as exc:
        # Windows without the symlink privilege. The agent then finds `vicoa`
        # wherever the user's PATH has it.
        logger.info("no vicoa link for sessions: %s", exc)
        return None
    return str(directory)


def path_with_own_command(path: str | None) -> str | None:
    directory = own_command_dir()
    if directory is None:
        return path
    rest = [entry for entry in (path or "").split(os.pathsep) if entry != directory]
    return os.pathsep.join([directory, *filter(None, rest)])
