"""Claude Code only accepts ``bypassPermissions`` (Skip permissions) mid-session
when it was launched with :data:`ALLOW_FLAG`, which leaves the mode the session
starts in alone.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from typing import Optional

from vicoa.agent_install import sdk_bundled_claude_path

ALLOW_FLAG = "allow-dangerously-skip-permissions"

# With the flag, 2.1.258 and older run commands in plan mode without asking.
# 2.1.283 is the oldest build checked not to.
_MIN_VERSION = (2, 1, 283)
_VERSION_TIMEOUT_SECONDS = 5

NEEDS_NEWER_CLAUDE = (
    f"Skip permissions needs Claude Code {'.'.join(map(str, _MIN_VERSION))} or "
    "later. Update it, or start a new session in this mode."
)
REFUSED_AS_ROOT = "Claude Code doesn't allow Skip permissions when running as root."
TURNED_OFF = (
    "Skip permissions is turned off in Claude Code's settings on this computer "
    "or by your organization."
)


def bypass_blocker(cli_path: Optional[str]) -> Optional[str]:
    """Why Claude can't be launched with :data:`ALLOW_FLAG`, in the words the
    user gets; None when it can.

    ``cli_path`` None means the CLI the SDK picks itself.
    """
    # Claude Code exits at launch when root passes the flag outside a sandbox.
    if _is_root() and os.environ.get("IS_SANDBOX") != "1":
        return REFUSED_AS_ROOT
    cli = cli_path or sdk_bundled_claude_path() or shutil.which("claude")
    version = _cli_version(cli) if cli else None
    if version is None or version < _MIN_VERSION:
        return NEEDS_NEWER_CLAUDE
    return None


def why_mode_refused(error: str, blocker: Optional[str]) -> str:
    """Matched on Claude Code's wording: the SDK raises the text alone."""
    if blocker is not None and "session was not launched with" in error:
        return blocker
    if "bypassPermissions because it is disabled" in error:
        return TURNED_OFF
    return error


def _is_root() -> bool:
    return hasattr(os, "getuid") and os.getuid() == 0


def _cli_version(cli: str) -> Optional[tuple[int, int, int]]:
    try:
        result = subprocess.run(
            [cli, "--version"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=_VERSION_TIMEOUT_SECONDS,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return None
    match = re.search(r"(\d+)\.(\d+)\.(\d+)", result.stdout)
    if match is None:
        return None
    return int(match[1]), int(match[2]), int(match[3])
