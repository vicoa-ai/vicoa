"""The ``vicoa`` command an agent runs is the one its daemon came from.

Agents call ``vicoa`` to message other sessions and update tasks. The one a
login shell finds may be missing or from another install, so sessions get this
install's own command first on PATH, and Codex, whose shells don't keep that
order, gets it as a function (``codex_shell_env``).
"""

import hashlib
import logging
import os
import shlex
import sys
import tempfile
from collections.abc import Mapping
from pathlib import Path

logger = logging.getLogger(__name__)

LINK_ROOT = Path.home() / ".vicoa" / "bin"
SHELL_ROOT = Path.home() / ".vicoa" / "shell"

_USER_ZDOTDIR = "VICOA_USER_ZDOTDIR"

# Each loads what the shell would have loaded without us, takes itself out of
# the environment and defines the command. Except in the shell Codex wraps
# around a command once it has a snapshot of the user's: that one only starts
# another, which has to come here in its turn.
_ZSHENV = """\
_vicoa_dir=$ZDOTDIR
if [[ -n ${{{user}+x}} ]]; then export ZDOTDIR=${user}; else unset ZDOTDIR; fi
[[ -r ${{ZDOTDIR:-$HOME}}/.zshenv ]] && . "${{ZDOTDIR:-$HOME}}/.zshenv"
if [[ $ZSH_EXECUTION_STRING == */shell_snapshots/* ]]; then
  export ZDOTDIR=$_vicoa_dir
else
  unset {user}
  vicoa() {{ {command} "$@" }}
fi
unset _vicoa_dir
"""
_BASH_ENV = """\
case $BASH_EXECUTION_STRING in
  */shell_snapshots/*) ;;
  *) unset BASH_ENV; vicoa() {{ {command} "$@"; }} ;;
esac
"""


def _own_command() -> Path | None:
    executable = Path(sys.executable)
    if getattr(sys, "frozen", False):
        return executable if executable.stem == "vicoa" else None
    script = executable.with_name("vicoa.exe" if os.name == "nt" else "vicoa")
    return script if script.is_file() else None


def _install_id(command: Path) -> str:
    return hashlib.sha256(str(command).encode()).hexdigest()[:12]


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
    directory = LINK_ROOT / _install_id(command)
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


def _write_if_changed(path: Path, text: str) -> None:
    if path.is_file() and path.read_text() == text:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as draft:
        draft.write(text)
    os.replace(draft.name, path)


def codex_shell_env(env: Mapping[str, str]) -> dict[str, str]:
    """What to add to the environment of the commands Codex runs, given ``env``.

    Codex runs them in a login shell, or with a snapshot of one, so the user's
    start-up files come after PATH is handed over and often put another
    ``vicoa`` first. In zsh and bash the command becomes a function, which goes
    before PATH, so PATH itself stays as the user made it. Another shell, or a
    user's own ``BASH_ENV``, is left alone.
    """
    command = _own_command()
    if command is None or os.name == "nt":
        return {}
    directory = SHELL_ROOT / _install_id(command)
    quoted = shlex.quote(str(command))
    try:
        _write_if_changed(
            directory / ".zshenv", _ZSHENV.format(user=_USER_ZDOTDIR, command=quoted)
        )
        _write_if_changed(directory / "bash_env.sh", _BASH_ENV.format(command=quoted))
    except OSError as exc:
        logger.info("no vicoa function for codex: %s", exc)
        return {}
    added = {"ZDOTDIR": str(directory)}
    if "ZDOTDIR" in env:
        added[_USER_ZDOTDIR] = env["ZDOTDIR"]
    if "BASH_ENV" not in env:
        added["BASH_ENV"] = str(directory / "bash_env.sh")
    return added
