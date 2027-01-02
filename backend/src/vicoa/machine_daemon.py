"""Background daemon that keeps a Vicoa CLI machine online for remote sessions."""

from __future__ import annotations

import base64
import contextlib
import enum
import getpass
import logging
import ntpath
import os
import platform
import re
import signal
import subprocess
import sys
import time
from datetime import datetime, timezone
from dataclasses import dataclass
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock, Thread
from typing import Any, Callable, Literal, Optional
from uuid import uuid4

import requests
from requests import Response

from integrations.utils.heartbeat import next_interval_from_response
from integrations.utils.registration import (
    FATAL_BEFORE_REGISTRATION,
    SERVER_UNAVAILABLE_BEFORE_REGISTRATION,
)
from vicoa.rpc.worktree_auto_name import AUTO_NAME_BUDGET_SECONDS, AutoNameInbox
from vicoa.session_markers import (
    clear_session_registered,
    clear_standby_ready,
    registered_marker_path,
    standby_is_ready,
)
from vicoa.prewarm import (
    PLACEHOLDER_SESSION_ID,
    PREWARM_MIN_AVAILABLE_BYTES,
    PrewarmPool,
    Standby,
    available_memory_bytes,
    prewarm_disabled,
    send_go,
    standby_key,
)
from vicoa.rpc.agent_ask import AgentQuestions
from vicoa.rpc.agent_models import (
    AgentChoices,
    AgentModelsRefresher,
    rpc_agents_param,
)
from vicoa.rpc.agent_sign_in import AgentSignIns
from vicoa.rpc.agent_updates import AgentUpdates
from vicoa.rpc.provider_ops import ProviderChecks
from vicoa.spawn_ws_client import SpawnRequestWsClient, full_jitter_delay
from vicoa.terminal.coalescer import TerminalOutputCoalescer
from vicoa.terminal.rpc import PTY_ORDERED_METHODS, PTY_RPC_METHODS, handle_pty_rpc
from vicoa.terminal.host_client import create_terminal_backend
from vicoa.terminal.pty_types import TerminalBackend
from requests.exceptions import HTTPError, RequestException, Timeout

from protocol.agent_ask import ASK_METHOD
from protocol.agent_chat import AGENT_COMMANDS_CAPABILITY
from protocol.agent_switch import (
    TAKE_OVER_METHOD,
    TAKE_OVER_TOKEN_ENV,
    TAKE_OVER_WAIT_SECONDS,
)
from protocol.system_prompt import SYSTEM_PROMPT_CAPABILITY
from protocol.started_sessions import WORKTREE, WORKTREE_REQUEST_CAPABILITY
from protocol.worktree_naming import AUTO_NAME_PARAM
from protocol.agent_catalog import PERMISSION_MODES, accepts_permission_mode
from protocol.agent_models import is_valid_effort_id
from integrations.headless.generic_acp import (
    GENERIC_ACP_AGENTS,
    effective_acp_agents,
    resolve_agent_binary,
)
from integrations.headless.pi_family.spec import PI_FAMILY_AGENTS
from integrations.headless.antigravity import spec as antigravity_spec
from vicoa.utils import (
    SESSION_TITLE_ENV,
    derive_ws_url,
    find_codex_cli,
    find_opencode_cli,
    get_git_identity,
    get_project_path,
)
from vicoa.machine_identity import (
    IdentityAction,
    api_key_fingerprint,
    decide_identity_action,
)
from vicoa.cli_shim import path_with_own_command
from vicoa.constants import HOSTED_API_URL, HOSTED_WEB_URL
from vicoa.machine_fingerprint import compute_stable_machine_id, hardware_id_hash
from vicoa.sdk.exceptions import AuthenticationError, MachineLimitReached
from vicoa.agent_homes import in_agent_home
from vicoa.agent_install import (
    MANAGED_AGENTS,
    SELF_UPDATE_OFF,
    AgentInstaller,
    InstallError,
    has_build_for_this_host,
    is_managed_path,
    managed_cli_path,
    pinned_build_env,
    sdk_bundled_claude_path,
    sdk_bundles_claude,
)
from vicoa.machine_state import (
    STATE_PATH,
    clear_daemon_pid,
    list_daemon_entries,
    normalize_base_url,
    read_daemon_entry,
    read_state_file,
    save_state_file,
    update_daemon_entry,
    write_daemon_entry,
)

logger = logging.getLogger(__name__)

DEFAULT_POLL_INTERVAL_SECONDS = 5
DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 30
# The first retry after a failed heartbeat; each further failure doubles it.
HEARTBEAT_RETRY_FIRST_SECONDS = 5.0
# How long `spawn-session` waits for the child to register before reporting
# failure. The runner's own retry budget is 20s
# (integrations/utils/registration.py); the rest is process-start slack. Must
# stay under the server's 30s RPC timeout (shared/websocket/rpc.py), or a slow
# but successful spawn reads as a timeout to the caller.
REGISTRATION_WAIT_SECONDS = 24.0
REQUEST_TIMEOUT_SECONDS = 15
MACHINE_LIMIT_ANSWER_TIMEOUT_SECONDS = 5.0

# Opaque CLI keys expire in ~90 days; the server only extends one with <7 days
# left. Checking every ~3 days lands ~2 renewal attempts inside that window well
# before expiry, so a machine whose daemon is alive never has to re-login. The
# daemon calls unconditionally — the server-side threshold makes it a no-op
# until it's actually due (and a no-op forever for grandfathered no-exp keys).
RENEW_ENDPOINT = "/api/v1/auth/api-keys/current/renew"
RENEW_CHECK_INTERVAL_SECONDS = 3 * 24 * 3600


@dataclass
class MachineRegistration:
    machine_id: str
    display_name: Optional[str]
    hostname: Optional[str]
    platform: Optional[str]


#: How long one agent CLI lookup is reused (see ``MachineDaemon._cli_cache``).
_CLI_LOOKUP_TTL_SECONDS = 5.0
#: Cache key for the Claude CLI exactly as the search found it, before the
#: Windows-shim substitution `_find_cli("claude")` applies.
_CLAUDE_AS_FOUND = "claude:as-found"

#: Why Claude reads as missing on a Windows machine whose only Claude is npm's.
_CLAUDE_NPM_SHIM_ON_WINDOWS = (
    "Claude Code from npm (claude.cmd) can't be run by Vicoa on Windows. "
    "Install Claude Code from Vicoa (your sign-in carries over), or the native "
    "build: irm https://claude.ai/install.ps1 | iex"
)


def _is_windows_batch(path: str) -> bool:
    """A Windows Claude the SDK can't start: anything but a native .exe.

    npm installs three shims, `claude.cmd`, `claude.ps1` and an extensionless
    sh script; the SDK refuses the first and CreateProcess can't run the
    others. Which one the search lands on depends on PATH.
    """
    return sys.platform == "win32" and not path.lower().endswith(".exe")


def _resolved_binary_args(flag: str, path: str | None) -> list[str]:
    """`[flag=path]` for a session runner, or nothing when the CLI wasn't found.

    The runner otherwise looks the CLI up on the PATH it inherits from this
    daemon, which is exactly the PATH that may not hold an installer-placed
    binary (an install made after the daemon started, a Windows installer that
    only edits the user PATH). Detection uses the wider search, so the launch
    has to carry what detection found or the two disagree: the picker says
    installed and the session dies at start. One `flag=value` token, because
    the frozen `vicoa headless` passes flags it doesn't know through to the
    runner as they are.
    """
    return [f"{flag}={path}"] if path else []


def _find_cli_in_common_locations(name: str) -> str | None:
    """Locate an npm-installed CLI even when the daemon's PATH is minimal.

    Thin wrapper kept for callers in this module; the real search lives
    in ``vicoa.utils.find_npm_cli`` (shared with the claude_code and
    codex_acp resolvers so they stay in lockstep).
    """
    from vicoa.utils import find_npm_cli

    return find_npm_cli(name)


def _session_creationflags() -> int:
    """Windows creation flags for a headless session child.

    ``CREATE_NO_WINDOW``, but only when the daemon has no console of its own,
    which is the case when the CLI starts it in the background
    (``DETACHED_PROCESS``). Windows then gives every session a fresh console,
    and without this flag that console gets a window. Creating the window
    draws on desktop heap and needs an interactive desktop; when either is
    missing the child dies with 0xC0000142 (STATUS_DLL_INIT_FAILED) before it
    runs a line. With the flag the console is windowless, which also stops a
    blank console window popping up per session.

    A daemon that does have a console (the desktop app spawns it without
    hiding one) keeps the old behaviour on purpose: sessions share that
    console and no new one is created, so nothing there can hit this failure,
    and a path that works stays exactly as it was.

    Deliberately not ``CREATE_NEW_PROCESS_GROUP``: it would disable Ctrl+C for
    the whole session tree, which agent CLIs may rely on to interrupt the
    commands they run, and sessions have never had it.

    0 elsewhere (Popen rejects anything else off Windows); POSIX detaches via
    the ``start_new_session`` passed alongside.
    """
    if sys.platform == "win32" and not _attached_to_console():
        return subprocess.CREATE_NO_WINDOW
    return 0


def _attached_to_console() -> bool:
    """Whether the daemon has a console a child would inherit (Windows only).

    ``GetConsoleProcessList`` counts the processes attached to our console and
    fails (returns 0) when there is none. If the probe itself breaks, report no
    console: the caller then adds ``CREATE_NO_WINDOW``, and a windowless
    console is harmless whether or not one existed.
    """
    if sys.platform != "win32":
        return False
    import ctypes

    try:
        pids = (ctypes.c_ulong * 1)()
        return ctypes.windll.kernel32.GetConsoleProcessList(pids, 1) > 0
    except Exception:  # noqa: BLE001 - a failed probe must never block a spawn
        return False


# Windows NTSTATUS failure codes start here. No POSIX exit code reaches this
# range, so a code at or above it is always Windows reporting that it killed
# the process itself.
_WINDOWS_STATUS_MIN = 0xC0000000

# NTSTATUS codes a session child can die with before running any of its own
# code, so its stderr log stays empty and the exit code is the only clue.
_WINDOWS_STATUS_NAMES: dict[int, str] = {
    0xC0000005: "STATUS_ACCESS_VIOLATION: the process crashed",
    0xC0000135: "STATUS_DLL_NOT_FOUND: a required DLL is missing",
    0xC0000142: "STATUS_DLL_INIT_FAILED: Windows could not initialize the process",
}


def _describe_exit_code(code: int | None) -> str:
    """Render a child's exit code for a failure message.

    Popen reports a Windows NTSTATUS as a large unsigned int (0xC0000142 comes
    back as 3221225794), which reads as noise; render those in hex, named when
    known. Every other code is left as is.
    """
    if code is None or code < _WINDOWS_STATUS_MIN:
        return str(code)
    hex_code = f"0x{code:08X}"
    name = _WINDOWS_STATUS_NAMES.get(code)
    return f"{hex_code} ({name})" if name else hex_code


# Why a `spawn-session` did not start. Clients record it on
# `session_create_failed`, so failures can be told apart without sending the
# message itself, which can carry paths and user names.
SpawnFailureCode = Literal[
    "invalid_request",  # the request itself was malformed
    "auth",  # this machine's credential is known to be dead
    "worktree_failed",  # creating the requested worktree failed
    "directory_failed",  # the working folder could not be created or opened
    "not_installed",  # the agent's CLI was not found on this machine
    "launch_failed",  # starting the session process failed
    "exited_early",  # the session process exited before it registered
    "server_unavailable",  # it gave up: the server never accepted its registration
    "registration_timeout",  # the session process never registered in time
]


@dataclass(frozen=True)
class SpawnFailure:
    """A failed `spawn-session`, as its RPC result reports it.

    `message` is what the user is shown; `code` is the stable cause. The two
    numbers are diagnostic details that are safe to record: the exit code of a
    session process that died before registering (a Windows NTSTATUS says more
    than any message), and the OS error number of a failed launch (2: the
    executable is missing, 5: access denied, 206: command line too long).
    """

    code: SpawnFailureCode
    message: str
    exit_code: int | None = None
    os_error: int | None = None

    def to_rpc(self) -> dict[str, Any]:
        result: dict[str, Any] = {"error": self.message, "error_code": self.code}
        if self.exit_code is not None:
            result["exit_code"] = self.exit_code
        if self.os_error is not None:
            result["os_error"] = self.os_error
        return result


class _SpawnRefused(Exception):
    """Raised inside a spawn to stop it with a classified failure."""

    def __init__(self, failure: SpawnFailure) -> None:
        super().__init__(failure.message)
        self.failure = failure


# How much of a session's stderr to read when it died before registering. The
# pi family and antigravity reports embed up to 4,000 characters of the agent's
# own stderr (up to 4 bytes each), and teardown logs follow; the file starts
# empty at each launch, so in practice this is the whole file.
_PRE_REGISTRATION_STDERR_BYTES = 64_000

# The prefix Python's logging puts on a runner's log lines: "2026-01-05
# 10:00:01,500 - integrations.headless.claude_code - ERROR - ".
_LOG_LINE_PREFIX = re.compile(
    r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} - \S+ - [A-Z]+ - "
)


def _reason_before_registration(stderr_tail: str) -> tuple[bool, str]:
    """Why a session process died before registering, from its stderr tail.

    Returns whether the server never accepted its registration, and the reason
    to show. The runner's own report line wins over whatever it logged after
    it (the Claude runner's ``main()`` logs the same error once more, with a
    timestamp), and is shown without its prefix. Without one, the last line,
    minus a logging prefix.
    """
    lines = stderr_tail.splitlines()
    for line in reversed(lines):
        if line.startswith(SERVER_UNAVAILABLE_BEFORE_REGISTRATION):
            return True, line[len(SERVER_UNAVAILABLE_BEFORE_REGISTRATION) :]
        if line.startswith(FATAL_BEFORE_REGISTRATION):
            return False, line[len(FATAL_BEFORE_REGISTRATION) :]
    return False, _LOG_LINE_PREFIX.sub("", lines[-1]) if lines else ""


def _new_worktree_param(spawn: dict[str, Any] | None) -> dict[str, Any] | None:
    param = (spawn or {}).get(WORKTREE)
    return param if isinstance(param, dict) and param.get("new") is True else None


def _directory_in_worktree(directory: str, worktree_info: dict[str, Any]) -> str:
    """``directory`` may be a subfolder of the repo (a monorepo session at
    ``repo/apps/web``): the worktree forks the whole repo and the agent starts at
    the same relative subfolder inside it."""
    requested = os.path.realpath(os.path.expanduser(directory.strip()))
    subdir = os.path.relpath(requested, worktree_info["repo_root"])
    if subdir and subdir != "." and not subdir.startswith(".."):
        return os.path.join(worktree_info["path"], subdir)
    return worktree_info["path"]


def _spawn_failure_from(exc: Exception) -> SpawnFailure:
    """Classify the exception that stopped a spawn before its process ran.

    The messages are the ones each case has always produced; only the code is
    new.
    """
    if isinstance(exc, _SpawnRefused):
        return exc.failure
    if isinstance(exc, ValueError):
        return SpawnFailure("invalid_request", str(exc))
    if isinstance(exc, AuthenticationError):
        return SpawnFailure("auth", f"Failed to launch headless session: {exc}")
    if isinstance(exc, RuntimeError):
        return SpawnFailure("launch_failed", str(exc))
    return SpawnFailure(
        "launch_failed",
        f"Failed to launch headless session: {exc}",
        os_error=_os_error_number(exc),
    )


def _os_error_number(exc: BaseException) -> int | None:
    """The OS error number behind an exception, if it has one.

    Windows sets `winerror` (the number Windows itself reports, e.g. 206) and
    maps it onto a less specific `errno`, so prefer it.
    """
    if not isinstance(exc, OSError):
        return None
    winerror = getattr(exc, "winerror", None)
    if isinstance(winerror, int):
        return winerror
    return exc.errno if isinstance(exc.errno, int) else None


def _pid_exists(pid: int) -> bool:
    if pid <= 0:
        return False

    if os.name == "nt":
        try:
            handle = subprocess.run(
                ["tasklist", "/FI", f"PID eq {pid}"],
                capture_output=True,
                check=False,
                text=True,
            )
        except Exception:
            return False
        return str(pid) in handle.stdout

    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True

    return True


# Windows puts quotes around an argument with a space in it.
_COMMAND_TOKEN = re.compile(r'"([^"]*)"|(\S+)')


def _split_command(command: str) -> list[str]:
    return [quoted or bare for quoted, bare in _COMMAND_TOKEN.findall(command)]


def _vicoa_subcommand(command: str) -> str | None:
    """Return the subcommand a ``vicoa`` command line runs, or ``None``.

    The subcommand is the token right after the vicoa entry point:
      /path/to/vicoa daemon ...                (frozen binary)
      /path/to/python /path/to/vicoa daemon    (entry-point script)
      /path/to/python -m vicoa.cli daemon ...
    ``ps`` joins argv with spaces, so an executable under a path with a space
    (``~/Library/Application Support/Vicoa/daemon/<version>/vicoa``) arrives
    split across tokens; its last piece still ends in ``/vicoa``.

    Only the program part is searched for the entry point. Everything after
    an option is arguments, and a headless session carries its whole initial
    prompt there (``--prompt <text>``), so a prompt that says "vicoa daemon"
    must never make the session look like a daemon.
    """
    parts = _split_command(command.lower())
    if not parts:
        return None
    is_python = ntpath.basename(parts[0]).startswith("python")
    for idx, part in enumerate(parts):
        is_entry = ntpath.basename(part) in ("vicoa", "vicoa.exe") or (
            part == "vicoa.cli" and idx > 0 and parts[idx - 1] == "-m"
        )
        if is_entry:
            return parts[idx + 1] if idx + 1 < len(parts) else None
        # Only a Python interpreter takes options (`-u`, `-m`) before the
        # entry point; any other option means we are already in the args.
        if part.startswith("-") and not (is_python and not part.startswith("--")):
            return None
    return None


def _command_looks_like_vicoa_daemon(command: str) -> bool:
    # Exclude processes where Node.js is the interpreter (first token). The npm
    # wrapper launches as `node <script>`, while the frozen binary and Python
    # entry-point are invoked directly — their argv[0] is never `node`.
    parts = _split_command(command.lower())
    if parts and ntpath.basename(parts[0]) in ("node", "node.exe"):
        return False
    return _vicoa_subcommand(command) == "daemon"


def _read_process_command(pid: int) -> str | None:
    if pid <= 0:
        return None

    if sys.platform.startswith("linux"):
        cmdline_path = Path("/proc") / str(pid) / "cmdline"
        try:
            raw = cmdline_path.read_bytes()
        except Exception:
            raw = b""
        if raw:
            parts = [part.decode("utf-8", errors="ignore") for part in raw.split(b"\0")]
            return " ".join(part for part in parts if part)

    if os.name == "posix":
        try:
            result = subprocess.run(
                ["ps", "-p", str(pid), "-o", "command="],
                capture_output=True,
                check=False,
                text=True,
            )
        except Exception:
            return None
        command = result.stdout.strip()
        return command or None

    return _read_windows_process_command(pid)


def _read_windows_process_command(pid: int) -> str | None:
    """Asked of Windows directly: PowerShell takes a second or more each time, and
    a starting daemon checks this more than once."""
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    class UnicodeString(ctypes.Structure):
        _fields_ = [
            ("length", wintypes.USHORT),
            ("maximum_length", wintypes.USHORT),
            ("text", ctypes.c_void_p),
        ]

    process_query_limited_information = 0x1000
    process_command_line_information = 60

    kernel32 = ctypes.WinDLL("kernel32")
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    query = ctypes.WinDLL("ntdll").NtQueryInformationProcess
    query.argtypes = [
        wintypes.HANDLE,
        ctypes.c_int,
        ctypes.c_void_p,
        wintypes.ULONG,
        ctypes.c_void_p,
    ]

    process = kernel32.OpenProcess(process_query_limited_information, False, pid)
    if not process:
        return None
    try:
        # The header, then the text it points at: at most 32,767 characters.
        buffer = ctypes.create_string_buffer(ctypes.sizeof(UnicodeString) + 65_536)
        status = query(
            process, process_command_line_information, buffer, len(buffer), None
        )
        if status != 0:
            return None
        header = UnicodeString.from_buffer(buffer)
        return ctypes.wstring_at(header.text, header.length // 2).strip() or None
    finally:
        kernel32.CloseHandle(process)


def _extract_base_url_from_command(command: str) -> str | None:
    """Pull the ``--base-url`` value out of a daemon's command line, if any.

    ``build_daemon_command`` always emits the flag, so every daemon spawned by
    this version is tagged, and so is the desktop shell's. Returns ``None`` when
    argv omits it: legacy daemons, desktop builds that passed no flag, and a
    ``vicoa daemon`` run by hand with only ``VICOA_API_URL`` set. Those resolve
    their server from ``VICOA_API_URL``, see ``_daemon_base_url``.
    """
    parts = command.split()
    for idx, part in enumerate(parts):
        if part == "--base-url" and idx + 1 < len(parts):
            return parts[idx + 1]
        if part.startswith("--base-url="):
            return part.split("=", 1)[1]
    return None


def _read_process_environ(
    pid: int, proc_root: Path = Path("/proc")
) -> dict[str, str] | None:
    """Return another process's environment, or ``None`` if it can't be read.

    Only Linux exposes it (``/proc/<pid>/environ``, readable by the same
    user). macOS (checked on 26) gives a non-root caller no environment for
    another process (``ps -E`` shows none), so there this is always ``None``.
    The values are the ones the process started with, which is what
    ``DEFAULT_API_URL`` reads at import.
    """
    if pid <= 0 or not sys.platform.startswith("linux"):
        return None
    try:
        raw = (proc_root / str(pid) / "environ").read_bytes()
    except OSError:
        return None
    if not raw:
        return None  # a zombie or kernel thread: nothing to go on
    environ: dict[str, str] = {}
    for entry in raw.split(b"\0"):
        name, sep, value = entry.partition(b"=")
        if sep and name:
            environ[name.decode("utf-8", errors="ignore")] = value.decode(
                "utf-8", errors="ignore"
            )
    return environ


def _daemon_own_url(pid: int, command: str) -> str | None:
    """The normalized URL of a running daemon's server, as its process says.

    ``--base-url`` on its command line wins. Without it, the daemon resolved
    ``DEFAULT_API_URL`` in its own process: its own ``VICOA_API_URL``, else the
    hosted server. ``None`` when there is no flag and its environment can't be
    read (macOS), so the caller has to look elsewhere.
    """
    flag = _extract_base_url_from_command(command)
    if flag:
        return normalize_base_url(flag)
    environ = _read_process_environ(pid)
    if environ is None:
        return None
    return normalize_base_url(environ.get("VICOA_API_URL") or HOSTED_API_URL)


def _recorded_urls_by_pid(state_path: Path) -> dict[int, str]:
    """``{pid: normalized_base_url}`` from the state file's per-URL entries.

    Every daemon stamps its own PID under its own URL as it starts
    (``MachineDaemon.register_machine``), so this names the server of a daemon
    whose process can't (no flag, unreadable environment). A PID recorded under
    two URLs is left out, since one of them is a stale entry and there is no
    telling which. A legacy flat state file gives nothing: its URL bucket was
    picked by whichever CLI read it, not by the daemon.
    """
    daemons = read_state_file(state_path).get("daemons")
    if not isinstance(daemons, dict):
        return {}
    by_pid: dict[int, str] = {}
    ambiguous: set[int] = set()
    for url, entry in daemons.items():
        if not isinstance(url, str) or not isinstance(entry, dict):
            continue
        pid = entry.get("daemon_pid")
        if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
            continue
        key = normalize_base_url(url)
        if by_pid.setdefault(pid, key) != key:
            ambiguous.add(pid)
    for pid in ambiguous:
        del by_pid[pid]
    return by_pid


def _daemon_base_url(pid: int, command: str, recorded: dict[int, str]) -> str:
    """The normalized URL of the server a running daemon talks to.

    What its own process says (``_daemon_own_url``), else the URL it recorded
    its PID under in the state file, else the hosted server. Never this
    process's ``VICOA_API_URL``: a caller pointed at another server would take
    the hosted daemon for its own, and ``--takeover`` would stop it.
    """
    own_url = _daemon_own_url(pid, command)
    if own_url is not None:
        return own_url
    return recorded.get(pid) or normalize_base_url(HOSTED_API_URL)


def _recorded_pid_is_live_daemon(base_url: str, pid: object) -> bool:
    """Whether the PID the state file holds for ``base_url`` is that daemon.

    It has to be alive and look like a vicoa daemon. A command we can't read is
    trusted, except on Windows, which shows us every process of our own user
    and soon gives a freed PID to another program. One whose own process names
    another server is a stale entry whose PID now belongs to someone else's
    daemon.
    """
    if isinstance(pid, bool) or not isinstance(pid, int) or not _pid_exists(pid):
        return False
    command = _read_process_command(pid)
    if command is None:
        return sys.platform != "win32"
    if not _command_looks_like_vicoa_daemon(command):
        return False
    own_url = _daemon_own_url(pid, command)
    return own_url is None or own_url == normalize_base_url(base_url)


def _scan_process_list_for_daemons(
    state_path: Path = STATE_PATH,
) -> dict[str, int]:
    """Return ``{normalized_base_url: pid}`` for every running vicoa daemon.

    Used as a fallback when the state file has no live entry for a URL: no
    daemon was running for it yet, the user cleared ``~/.vicoa/`` while one
    was, or it runs under another ``HOME``. Each daemon is filed under the URL
    it uses itself (``_daemon_base_url``).
    """
    if os.name != "posix":
        return {}

    try:
        result = subprocess.run(
            ["ps", "ax", "-o", "pid=,command="],
            capture_output=True,
            check=False,
            text=True,
        )
    except Exception:
        return {}

    recorded = _recorded_urls_by_pid(state_path)
    discovered: dict[str, int] = {}
    for line in result.stdout.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        pid_text, _, command = stripped.partition(" ")
        if not pid_text.isdigit():
            continue
        pid = int(pid_text)
        if pid == os.getpid():
            continue
        if not _command_looks_like_vicoa_daemon(command):
            continue
        key = _daemon_base_url(pid, command, recorded)
        # First match wins — there should never be two daemons for the same
        # URL, but if there are, the older PID is the live one we care about.
        discovered.setdefault(key, pid)
    return discovered


def migrate_legacy_flat_state(
    fallback_base_url: str, state_path: Path = STATE_PATH
) -> None:
    """One-shot upgrade migration for pre-multi-daemon state files.

    Old CLI versions persisted a single flat
    ``{daemon_pid, machine_id, display_name}`` at the top level — the
    ``machine_id`` belonged to whichever backend the most-recent daemon last
    registered against, not necessarily the default URL. The naive in-memory
    migration in ``_get_daemons_section`` always buckets that machine_id under
    the default URL, which orphans the user's existing backend machine row
    when the upgraded daemon is run against a custom ``--base-url``
    (the file-listing RPC then resolves to a stale, offline machine).

    This helper does the on-disk migration with two signals:

    1. If the legacy ``daemon_pid`` is still alive, read its argv and bucket
       under the ``--base-url`` it was actually launched with. This is the
       authoritative signal — the running daemon's URL is the URL its
       machine_id belongs to.
    2. Otherwise (legacy daemon already stopped before the upgrade) fall back
       to ``fallback_base_url``. Callers pass the URL the user is *currently*
       working with (e.g. ``args.base_url`` for ``vicoa daemon``), so users
       who consistently target the same URL keep their machine identity.

    Safe to call repeatedly — once the state file has a ``daemons`` key
    (i.e. has been touched by the new CLI) this is a no-op.
    """
    state = read_state_file(state_path)
    if "daemons" in state:
        return  # already in new shape; nothing to do

    legacy_pid = state.get(_PID_KEY := "daemon_pid")
    legacy_machine_id = state.get(_MID_KEY := "machine_id")
    legacy_display = state.get(_DN_KEY := "display_name")
    if not any([legacy_pid, legacy_machine_id, legacy_display]):
        # Nothing worth preserving — leave the file alone so the next
        # ``update_daemon_entry`` call writes a clean new-shape file.
        return

    target_url = fallback_base_url
    if isinstance(legacy_pid, int) and legacy_pid > 0 and _pid_exists(legacy_pid):
        command = _read_process_command(legacy_pid)
        if command and _command_looks_like_vicoa_daemon(command):
            extracted = _extract_base_url_from_command(command)
            if extracted:
                target_url = extracted

    entry: dict[str, Any] = {}
    if isinstance(legacy_pid, int) and legacy_pid > 0:
        entry[_PID_KEY] = legacy_pid
    if isinstance(legacy_machine_id, str) and legacy_machine_id:
        entry[_MID_KEY] = legacy_machine_id
    if isinstance(legacy_display, str) and legacy_display:
        entry[_DN_KEY] = legacy_display

    save_state_file({"daemons": {normalize_base_url(target_url): entry}}, state_path)


def find_running_daemon_pid(base_url: str, state_path: Path = STATE_PATH) -> int | None:
    """Return the live PID of the daemon for ``base_url``, or ``None``.

    Looks at the persisted state first, then falls back to scanning the
    process list and self-heals state when it finds an unrecorded match.
    """
    entry = read_daemon_entry(base_url, state_path)
    daemon_pid = entry.get("daemon_pid")
    if isinstance(daemon_pid, int) and _recorded_pid_is_live_daemon(
        base_url, daemon_pid
    ):
        return daemon_pid

    discovered = _scan_process_list_for_daemons(state_path)
    pid = discovered.get(normalize_base_url(base_url))
    if pid is not None:
        try:
            update_daemon_entry(base_url, {"daemon_pid": pid}, state_path)
        except Exception:
            pass
        return pid

    return None


def list_running_daemons(
    state_path: Path = STATE_PATH,
) -> list[tuple[str, int]]:
    """Return ``[(normalized_base_url, pid)]`` for every live vicoa daemon.

    Merges the persisted state with a process-list scan so a daemon that the
    state file doesn't know about (or vice-versa) still surfaces.
    """
    result: dict[str, int] = {}
    for url, entry in list_daemon_entries(state_path).items():
        pid = entry.get("daemon_pid")
        if isinstance(pid, int) and _recorded_pid_is_live_daemon(url, pid):
            result[url] = pid

    validated = set(result.values())
    for url, pid in _scan_process_list_for_daemons(state_path).items():
        # A daemon the state file already validated keeps that URL: listing it
        # a second time under the scan's URL would make `vicoa stop daemon`
        # stop it once and then report the second stop as failed.
        if pid in validated:
            continue
        result.setdefault(url, pid)

    return sorted(result.items())


def _reset_state_on_identity_change(
    api_key: str, base_url: str, state_path: Path
) -> None:
    """Execute the verdict from ``decide_identity_action``: stop the running
    daemon and clear ``base_url``'s entry on RESET, stamp the fingerprint on
    STAMP_FINGERPRINT, no-op on NONE.

    The policy (read state, compute action, optional ownership ping) lives
    in ``vicoa.machine_identity`` so it stays testable without patching
    subprocess kills; this function is the side-effect half.
    """
    action = decide_identity_action(api_key, base_url, state_path)
    if action is IdentityAction.RESET:
        stop_background_daemon(base_url=base_url, state_path=state_path)
        write_daemon_entry(base_url, {}, state_path)
    elif action is IdentityAction.STAMP_FINGERPRINT:
        update_daemon_entry(
            base_url,
            {"api_key_fingerprint": api_key_fingerprint(api_key)},
            state_path,
        )


def _is_permanent_refusal(exc: RequestException) -> bool:
    if not isinstance(exc, HTTPError) or exc.response is None:
        return False
    status = exc.response.status_code
    return 400 <= status < 500 and status not in (408, 429)


def machine_limit_message(detail: str, upgrade_url: str = "") -> str:
    """What every surface tells the user when the plan has no room for this
    host. One function because two paths print it — a foreground
    ``vicoa daemon`` and the daemon `vicoa <agent>` spawns for you — and a
    user who hits it twice should not get two different explanations.

    `detail` is the server's sentence, shown verbatim. The upgrade line is
    omitted when the server named no URL: a self-host meters nothing and sells
    nothing, and a guessed link is worse than none.
    """
    lines = [
        f"Vicoa: {detail}",
        # The dialog puts this in its title; the CLI has no title, so it says
        # the consequence outright or the user is left with only a number.
        "This computer won't show up in the Vicoa app.",
    ]
    if upgrade_url:
        lines.append(f"Upgrade: {upgrade_url}")
    lines.append("Or free one up in the Vicoa app, under Settings > Machines.")
    return "\n".join(lines)


def web_address(base_url: str, auth_url: str | None) -> str | None:
    """The web app to name for the server at ``base_url``, or None.

    The CLI signs in on ``auth_url``, which falls back to the hosted site, so a
    self-hosted server with no ``--auth-url`` or ``VICOA_AUTH_URL`` of its own
    would be pointed there. The hosted site is named only for the hosted server.
    """
    web = (auth_url or HOSTED_WEB_URL).rstrip("/")
    hosted_web = normalize_base_url(web) == normalize_base_url(HOSTED_WEB_URL)
    hosted_api = normalize_base_url(base_url) == normalize_base_url(HOSTED_API_URL)
    if hosted_web and not hosted_api:
        return None
    return web


def connected_notice(*, web_url: str | None, foreground: bool) -> str:
    """What ``vicoa daemon`` prints once it has registered this computer.

    ``foreground`` says its output is a terminal someone could close. ASCII
    only: a daemon the CLI starts writes to DEVNULL, and on Windows a stream
    that isn't the console uses the ANSI code page (Python's ``sys.stdout``
    docs).
    """
    where = f": {web_url}/dashboard/sessions/new" if web_url else "."
    lines = [
        "This computer is connected to Vicoa.",
        f"Start a session from New Session in the Vicoa app{where}",
    ]
    if foreground:
        lines.append(
            "Keep this window open so the app can start sessions on this computer."
        )
    return "\n".join(lines)


def wait_for_registered_daemon(
    base_url: str,
    *,
    timeout_seconds: float = 10.0,
    state_path: Path = STATE_PATH,
) -> bool:
    """Whether a daemon for ``base_url`` runs and has registered this computer.

    One the CLI has just started may still be registering, so this waits up to
    ``timeout_seconds`` for it to register, be refused, or exit.
    """
    deadline = time.monotonic() + timeout_seconds
    while True:
        pid = find_running_daemon_pid(base_url, state_path)
        if pid is None:
            return False
        entry = read_daemon_entry(base_url, state_path)
        if entry.get("machine_limit_at") or entry.get("auth_invalid_at"):
            return False
        if entry.get("registered_pid") == pid:
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.2)


def _refused_again(
    base_url: str,
    earlier_refusal: str,
    process: subprocess.Popen[Any],
    state_path: Path,
) -> bool:
    """Waits for the spawned daemon to stamp the state file again, or to clear the
    stamp by registering. No answer in time counts as "no"."""
    deadline = time.monotonic() + MACHINE_LIMIT_ANSWER_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        # Before the read: a daemon that is refused stamps the file, then exits.
        exited = process.poll() is not None
        entry = read_daemon_entry(base_url, state_path)
        # An entry caught half-written reads as empty, which says nothing.
        if entry:
            stamp = entry.get("machine_limit_at")
            if stamp != earlier_refusal:
                return bool(stamp)
        if exited:
            return False
        time.sleep(0.1)
    return False


class DaemonStartResult(enum.Enum):
    """Outcome of ``ensure_background_daemon_running``.

    Replaces the old bool so the foreground caller can distinguish a
    deliberately-not-spawned dead credential (``AUTH_INVALID``) or a plan that
    still has no room for this host (``MACHINE_LIMIT``) from a normal
    spawn/skip, and say so.
    """

    SPAWNED = "spawned"
    ALREADY_RUNNING = "already_running"
    AUTH_INVALID = "auth_invalid"
    MACHINE_LIMIT = "machine_limit"


def ensure_background_daemon_running(
    *,
    api_key: str,
    base_url: str,
    cwd: str | None = None,
    state_path: Path = STATE_PATH,
    vicoa: list[str] | None = None,
) -> DaemonStartResult:
    """Spawn a daemon for ``base_url`` if one isn't already running for it.

    ``vicoa`` is the command that runs the CLI, when it isn't this one.
    """
    # If the state file is still in the pre-multi-daemon flat shape, migrate
    # it under the URL the caller is asking us to run against (or whichever
    # URL the live legacy PID was actually using, when discoverable). Doing
    # this BEFORE the lookup means the existing machine_id is recovered into
    # the right bucket, so the backend re-registers as the same machine.
    migrate_legacy_flat_state(base_url, state_path)
    # User-switch defense: if the persisted machine identity was registered
    # under a different API key, stop the old daemon and clear the entry so
    # the spawn below re-registers under the new identity. Same-user reauth
    # (same key) is a no-op; legacy state without a fingerprint takes a one
    # -time backend ownership ping.
    _reset_state_on_identity_change(api_key, base_url, state_path)

    # A previous daemon flagged this credential dead (401) and nulled its PID.
    # If the current key still matches the stored fingerprint, re-spawning
    # would just produce another doomed daemon — so refuse and let the caller
    # surface the disconnected message. `_reset_state_on_identity_change`
    # already wiped the entry on a key change, so a match here means the SAME
    # dead key; re-auth mints a new key, wipes the entry, and clears this.
    entry = read_daemon_entry(base_url, state_path)
    if entry.get("auth_invalid_at") and entry.get(
        "api_key_fingerprint"
    ) == api_key_fingerprint(api_key):
        return DaemonStartResult.AUTH_INVALID

    running_pid = find_running_daemon_pid(base_url, state_path)
    if running_pid is not None:
        return DaemonStartResult.ALREADY_RUNNING

    command = build_daemon_command(api_key=api_key, base_url=base_url, vicoa=vicoa)

    popen_kwargs: dict[str, Any] = {
        "cwd": cwd or os.getcwd(),
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "stdin": subprocess.DEVNULL,
    }
    if os.name == "nt":
        popen_kwargs["creationflags"] = (
            subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
        )
    else:
        popen_kwargs["start_new_session"] = True

    process = subprocess.Popen(command, **popen_kwargs)
    update_daemon_entry(base_url, {"daemon_pid": process.pid}, state_path)

    # An earlier daemon found the plan full. Only the server knows whether that
    # still holds, and a refusal would be silent: the daemon's stdout goes to
    # DEVNULL.
    earlier_refusal = entry.get("machine_limit_at")
    if earlier_refusal and _refused_again(
        base_url, earlier_refusal, process, state_path
    ):
        return DaemonStartResult.MACHINE_LIMIT
    return DaemonStartResult.SPAWNED


def build_daemon_command(
    *, api_key: str, base_url: str, vicoa: list[str] | None = None
) -> list[str]:
    if vicoa is None:
        # A PyInstaller binary is invoked directly.
        frozen = getattr(sys, "frozen", False)
        vicoa = [sys.executable] if frozen else [sys.executable, "-m", "vicoa.cli"]
    return [
        *vicoa,
        "daemon",
        "--api-key",
        api_key,
        "--base-url",
        base_url,
    ]


def stop_background_daemon(
    *,
    base_url: str,
    state_path: Path = STATE_PATH,
    timeout_seconds: float = 5.0,
) -> tuple[bool, str]:
    """Terminate the daemon for ``base_url``. Clears its PID on success."""
    daemon_pid = find_running_daemon_pid(base_url, state_path)
    if daemon_pid is None:
        return False, "No active Vicoa connection."

    command = _read_process_command(daemon_pid)
    if command is not None and not _command_looks_like_vicoa_daemon(command):
        return False, "No active Vicoa connection."

    try:
        # On Windows this ends the process at once. `taskkill` without `/F` only
        # asks a window to close, and the daemon has none.
        os.kill(daemon_pid, signal.SIGTERM)
    except OSError as exc:
        if _pid_exists(daemon_pid):
            return False, f"Failed to stop Vicoa connection: {exc}"

    deadline = time.time() + timeout_seconds
    while time.time() < deadline:
        if not _pid_exists(daemon_pid):
            clear_daemon_pid(base_url, state_path)
            return True, "Stopped Vicoa connection."
        time.sleep(0.1)

    if os.name != "nt":
        try:
            os.kill(daemon_pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except Exception as exc:
            return False, f"Failed to stop Vicoa connection: {exc}"

        deadline = time.time() + 2.0
        while time.time() < deadline:
            if not _pid_exists(daemon_pid):
                clear_daemon_pid(base_url, state_path)
                return True, "Stopped Vicoa connection."
            time.sleep(0.1)

    return False, "Failed to stop Vicoa connection."


# Agents whose headless runner can bring its engine up before registering
# (``SUPPORTS_ENGINE_STANDBY``); only these are prewarmed. Every ACP agent,
# user-defined ones included, runs on the generic ACP runner, which can; see
# ``supports_engine_standby``. tests/test_prewarm.py keeps this in step with
# the runners. Antigravity is left out on purpose: agy records a conversation
# in its own history the moment it starts, so every unused prewarm would leave
# an empty one behind (and become its "last conversation" for the folder).
ENGINE_STANDBY_AGENTS = frozenset({"claude", "codex", "opencode", *PI_FAMILY_AGENTS})


def supports_engine_standby(agent: str) -> bool:
    """Whether a session of this (normalized) agent can be prewarmed."""
    return agent in ENGINE_STANDBY_AGENTS or agent in effective_acp_agents()


class MachineDaemon:
    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,
        poll_interval: int = DEFAULT_POLL_INTERVAL_SECONDS,
        heartbeat_interval: int = DEFAULT_HEARTBEAT_INTERVAL_SECONDS,
        cli_version: str | None = None,
        ws_url: str | None = None,
    ) -> None:
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.poll_interval = max(1, poll_interval)
        self.heartbeat_interval = max(5, heartbeat_interval)
        self.cli_version = cli_version
        # When set, spawn requests arrive over the WebSocket /ws endpoint;
        # otherwise the daemon falls back to the legacy SSE stream.
        self.ws_url = ws_url
        self.session = requests.Session()
        self.session.headers.update(
            {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            }
        )
        # Tag every REST request with the daemon version so the server can
        # compute the Wave B SSE-retirement gate (websocket-migration §4 item 6).
        if cli_version:
            self.session.headers["X-CLI-Version"] = cli_version
        self.machine_id: Optional[str] = None
        # Assigned by the desktop runner (local_server.runner) so the local
        # /healthz endpoint can report cloud auth state to the tray. Called
        # with "connected" after a successful registration and "auth_failed"
        # on fatal auth; None (the default) everywhere else.
        self.on_cloud_status: Callable[[str], None] | None = None
        # Set by the desktop runner, whose process outlives `run()`: nothing
        # would restart a daemon that failed to register.
        self.retry_registration: bool = False
        # Printed after the first registration of this process, then cleared,
        # so a later registration stays quiet. Set by ``run_daemon``.
        self.connected_notice: str | None = None
        self._last_heartbeat_sent: float = 0.0
        # Cadence for the next tick; the server adjusts it per response, and a
        # failure shortens it (see ``send_heartbeat``).
        self._heartbeat_interval_next: float = float(self.heartbeat_interval)
        self._heartbeat_failures: int = 0
        # Set by any REST 401 (see ``_raise_for_auth``). The cross-thread
        # signal that the credential is dead: a background heartbeat thread
        # sets it, the main loop watches it to stop the stream and exit.
        self._fatal_auth = Event()
        # Agent CLIs this daemon downloads itself (`agent-install`); a finished
        # install re-publishes `available_agents` so every client sees it.
        self._agent_installer = AgentInstaller(on_installed=self._on_agent_installed)
        # agent -> (looked up at, CLI path): one spawn asks for the same CLI
        # several times (precheck, command, env), and each full search may
        # run `npm config get prefix`. Cleared on every scan and install.
        self._cli_cache: dict[str, tuple[float, str | None]] = {}
        # Bumped by every clear, so a lookup that started before an install
        # finished can't write its stale answer back afterwards.
        self._cli_cache_generation = 0
        # The `available_agents` the machine row last got from us, so a spawn
        # that finds an agent gone can tell whether the pickers still offer it.
        self._published_agents: dict[str, bool] = {}
        self._agent_models = AgentModelsRefresher(
            binary_for=self._model_listing_binary,
            env_for=self._model_listing_env,
            publish=self._publish_agent_models,
        )
        self._agent_questions = AgentQuestions(
            binary_for=self._model_listing_binary,
            env_for=self._model_listing_env,
        )
        self._agent_updates = AgentUpdates(
            binary_for=self._agent_cli,
            env_for=self._model_listing_env,
            ships_with_vicoa=lambda path: (
                is_managed_path(path) or path == sdk_bundled_claude_path()
            ),
            on_updated=self._on_agent_updated,
        )
        self._agent_sign_ins = AgentSignIns(
            binary_for=self._model_listing_binary,
            env_for=self._model_listing_env,
            on_signed_in=lambda agent: self._agent_models.refresh_in_background(
                [agent]
            ),
        )
        self._provider_checks = ProviderChecks(self._cache_agent_models_from_probe)
        # Prewarmed sessions waiting for their spawn (see vicoa.prewarm).
        self._prewarm = PrewarmPool(on_discard=self._forget_standby)
        # Set when registration is refused for want of plan capacity (402 with
        # the `limit.machines` capability). Separate from _fatal_auth because
        # the credential is fine — only the plan is full — so the state file
        # must NOT be stamped auth-invalid and the fix is a purchase or
        # removing a machine, not signing in again.
        self._machine_limit = Event()
        # The server's sentence from the 402, kept for `_handle_machine_limit`
        # to persist and for the local server to report on /healthz.
        self._machine_limit_detail = ""
        # Where to upgrade, when the server named one. Empty on a self-host,
        # which meters nothing and sells nothing.
        self._machine_limit_upgrade_url = ""
        # Set by ``request_stop()`` — the desktop local-listener runner's
        # shutdown path. A plain ``vicoa daemon`` never requests a stop (its
        # lifetime is the process's), so both stay inert outside the desktop.
        self._stop_requested = Event()
        # Wakes the background key-renewal loop out of its long sleep so it exits
        # promptly on shutdown or a dead credential.
        self._stop_renewal = Event()
        self._ws_client: Optional[SpawnRequestWsClient] = None
        # Terminals opened on THIS machine from another device (the remote
        # `pty-*` path). Built lazily on first use — a daemon that never serves
        # a remote terminal never spawns the coalescer thread. Distinct from the
        # desktop local_server's backend (that one drives this machine's OWN UI
        # over 127.0.0.1), though both may use the same pty host.
        self._terminal_service: Optional[TerminalBackend] = None
        self._pty_coalescer: Optional[TerminalOutputCoalescer] = None
        self._terminal_lock = Lock()
        self._active_request_ids: set[str] = set()
        self._active_request_ids_lock = Lock()
        self._spawn_executor = ThreadPoolExecutor(
            max_workers=4, thread_name_prefix="spawn"
        )
        # Worktrees (resolved paths) with a setup run in flight, so a spawn and
        # a client's `worktree-run-setup` for the same worktree never race two
        # `npm ci`s against each other.
        self._worktree_setup_running: set[str] = set()
        self._worktree_setup_lock = Lock()
        # Names the server generates for a spawn's new worktree, pushed while
        # the checkout runs (`protocol.worktree_naming`).
        self._auto_names = AutoNameInbox()

    # ------------------------------------------------------------------
    # Persistence helpers — each daemon owns its own per-base-url entry.
    # ------------------------------------------------------------------
    def _load_entry(self) -> dict[str, Any]:
        return read_daemon_entry(self.base_url)

    def _persist_entry(self, updates: dict[str, Any]) -> None:
        try:
            update_daemon_entry(self.base_url, updates)
        except Exception as exc:
            print(f"[daemon] failed to persist state: {exc}")

    def _notify_cloud_status(self, status: str) -> None:
        """Report a cloud-auth transition to the local server, when attached.

        Best-effort by design: the callback only feeds the desktop tray's
        /healthz view, so a broken callback must never take the daemon down.
        """
        callback = self.on_cloud_status
        if callback is None:
            return
        try:
            callback(status)
        except Exception:
            logger.exception("cloud-status callback failed (status=%s)", status)

    @property
    def fatal_auth(self) -> bool:
        """Read-only: has a 401 marked this daemon's credential dead?

        The desktop local-listener runner reads this after ``run()`` returns
        to tell fatal auth apart from any other exit; nothing here mutates
        fatal-auth state.
        """
        return self._fatal_auth.is_set()

    @property
    def machine_limit_reached(self) -> bool:
        """Read-only: did registration fail because the plan is full?

        Read by the desktop local-listener runner after ``run()`` returns, the
        same way it reads ``fatal_auth`` — the two are the only non-crash
        reasons a daemon gives up at startup, and they need different UI.
        """
        return self._machine_limit.is_set()

    @property
    def machine_limit_detail(self) -> str:
        """The server's sentence for the refusal, or "" when there was none.

        Shown verbatim rather than reworded locally so the number in it always
        matches the plan the server actually applied."""
        return self._machine_limit_detail

    @property
    def machine_limit_upgrade_url(self) -> str:
        """Where to upgrade, as the server named it; "" when it named none."""
        return self._machine_limit_upgrade_url

    def request_stop(self) -> None:
        """Ask a ``run()`` blocking on another thread to wind down.

        Desktop local-listener shutdown only: stops the spawn WS client so
        ``_ws_listen_for_spawn_requests`` returns and ``run()`` exits through
        its normal cleanup. The plain ``vicoa daemon`` path never calls this.
        Covers the WS listen path only — the local-listener daemon always has
        ``ws_url`` set, so it never sits in the legacy SSE loop.
        """
        self._stop_requested.set()
        self._stop_renewal.set()
        client = self._ws_client
        if client is not None:
            client.stop()

    # ------------------------------------------------------------------
    # REST helpers
    # ------------------------------------------------------------------
    def _raise_for_auth(self, response: Response) -> None:
        """Convert an agent-server 401 into a fatal-auth signal.

        A 401 means the daemon's credential is genuinely dead (revoked key or
        deleted user) — nothing between the daemon and origin emits a spurious
        401 (Fly's proxy 5xx's on infra problems). Raising ``AuthenticationError``
        — which is NOT a ``RequestException`` — lets it escape the broad
        ``except RequestException`` in the heartbeat/poll loops instead of being
        swallowed and retried forever.
        """
        if response.status_code == 401:
            self._fatal_auth.set()
            raise AuthenticationError("agent server rejected credentials (401)")

    def _raise_for_machine_limit(self, response: Response) -> None:
        """Turn a plan-capacity refusal of `/machines/register` into a typed error.

        Only the machines capability is treated this way. A 402 carrying some
        other capability is not about this host's right to exist, so it falls
        through to ``raise_for_status`` like any other error rather than
        quietly taking the daemon down.
        """
        if response.status_code != 402:
            return
        detail = "This account has no room for another machine."
        capability = ""
        upgrade_url = ""
        try:
            body = response.json()
            capability = str(body.get("capability") or "")
            detail = str(body.get("detail") or detail)
            upgrade_url = str(body.get("upgrade_url") or "")
        except ValueError:
            pass
        if capability and capability != "limit.machines":
            return
        self._machine_limit_detail = detail
        self._machine_limit_upgrade_url = upgrade_url
        self._machine_limit.set()
        raise MachineLimitReached(detail, upgrade_url)

    def _handle_machine_limit(self) -> None:
        """Persist the give-up and tell the desktop, without faulting the key.

        Mirrors ``_handle_fatal_auth`` minus ``auth_invalid_at``: clearing
        ``daemon_pid`` stops a foreground ``vicoa <agent>`` from treating this
        dead process as the live owner, while leaving the credential intact so
        the next launch — after an upgrade, or after the user removes a machine
        — registers normally with no re-auth.
        """
        self._persist_entry(
            {
                "daemon_pid": None,
                "machine_limit_at": datetime.now(timezone.utc).isoformat(),
                # The server's own sentence. Stamped because every surface that
                # has to explain this reads the state file, not our stdout: a
                # CLI-spawned daemon runs with stdout at DEVNULL, and the
                # desktop's daemon is a child process nobody is watching.
                "machine_limit_detail": self._machine_limit_detail,
                "machine_limit_upgrade_url": self._machine_limit_upgrade_url,
            }
        )
        self._notify_cloud_status("machine_limit")
        logger.info("[daemon] machine limit reached; not registering, exiting")

    def _handle_fatal_auth(self) -> None:
        """Persist the dead-credential verdict so the daemon can exit cleanly.

        The merging persist keeps ``machine_id``/``display_name``/
        ``api_key_fingerprint`` while nulling ``daemon_pid`` (a foreground
        ``vicoa <agent>`` must not treat us as the live owner) and stamping
        ``auth_invalid_at`` so the next foreground launch with the SAME key
        prints the disconnected message instead of respawning a doomed daemon.
        ``register_machine`` clears the stamp on the next successful re-auth.
        """
        self._persist_entry(
            {
                "auth_invalid_at": datetime.now(timezone.utc).isoformat(),
                "daemon_pid": None,
            }
        )
        self._notify_cloud_status("auth_failed")
        logger.info("[daemon] credential rejected (401); link disconnected, exiting")

    def _post(self, path: str, payload: dict[str, Any] | None = None) -> Response:
        url = f"{self.base_url}{path}"
        response = self.session.post(url, json=payload, timeout=REQUEST_TIMEOUT_SECONDS)
        self._raise_for_auth(response)
        return response

    # ------------------------------------------------------------------
    # Credential renewal — keeps an opaque CLI key from lapsing while the
    # daemon is alive (server extends its expiry in place; the token is
    # unchanged, so machine identity is never reset).
    # ------------------------------------------------------------------
    def _renewal_loop(self) -> None:
        # Renew once at startup so a key that lapsed toward expiry during a long
        # offline gap is pushed forward immediately, then on a slow heartbeat.
        self._try_renew()
        while not self._stop_renewal.wait(RENEW_CHECK_INTERVAL_SECONDS):
            self._try_renew()

    def _try_renew(self) -> None:
        try:
            self._post(RENEW_ENDPOINT).raise_for_status()
        except AuthenticationError:
            # The credential is already dead — the heartbeat/main loop owns the
            # fatal-auth exit. Stop looping so we don't hammer a 401.
            self._stop_renewal.set()
        except RequestException as exc:
            # Transient (network, 5xx, or a Postgres hiccup surfacing as 500):
            # the key is unchanged, so just try again next cycle.
            logger.debug("[daemon] key renewal deferred: %s", exc)

    def _patch(self, path: str, payload: dict[str, Any]) -> Response:
        url = f"{self.base_url}{path}"
        response = self.session.patch(
            url, json=payload, timeout=REQUEST_TIMEOUT_SECONDS
        )
        self._raise_for_auth(response)
        return response

    def _put(self, path: str, payload: dict[str, Any]) -> Response:
        url = f"{self.base_url}{path}"
        response = self.session.put(url, json=payload, timeout=REQUEST_TIMEOUT_SECONDS)
        self._raise_for_auth(response)
        return response

    # ------------------------------------------------------------------
    # Registration & heartbeat
    # ------------------------------------------------------------------
    def _detect_available_agents(self) -> dict[str, bool]:
        """Which agent CLIs are installed on this machine (D2).

        `_check_agent_installation` returns None when the CLI is found, so a
        None result maps to True. Detection runs once here at registration —
        cheap, and it avoids spawning `--version` subprocesses on the heartbeat
        loop (D3). It runs again on a Rescan (`scan-agents`) and after every
        agent install the daemon makes itself (`_publish_available_agents`).
        """
        self._forget_cli_lookups()
        return {
            agent: self._check_agent_installation(agent) is None
            for agent in self._known_agent_ids()
        }

    @staticmethod
    def _known_agent_ids() -> tuple[str, ...]:
        """Every agent id this daemon can spawn, built-ins and config alike."""
        return (
            "claude",
            "codex",
            "opencode",
            *effective_acp_agents(),
            *PI_FAMILY_AGENTS,
            antigravity_spec.CATALOG_ID,
        )

    def _agent_labels(self) -> dict[str, str]:
        """Display name per agent id, for ids no client catalog can know.

        A provider from `agents.providers` exists only in this machine's
        config, so its label has to travel with `available_agents` or the
        apps are left prettifying the id. Published alongside it, with the
        same wholesale-replace semantics.
        """
        return {
            agent: self._agent_display_name(agent) for agent in self._known_agent_ids()
        }

    def _capabilities(self) -> list[str]:
        """Feature flags the app reads from machine metadata to feature-detect.

        `worktree` tells the app this daemon understands the `spawn-session`
        `worktree` param and the `git-worktree-*` RPCs, so it can show the
        worktree option. An old daemon omits it and the app stays hidden.

        `worktree-name` tells the app the spawn-session `worktree.name` param
        is honoured and the `git-worktree-check-name` RPC is routable here, so
        the picker can offer a name field for a new worktree. Gated separately
        from `worktree` because an old daemon drops the unknown `name` *silently*
        and spawns a random slug — the user would type a name and get another.

        `agent-scan` tells the app the `scan-agents` RPC is routable here,
        so the desktop agent scan can offer a Rescan button. An old daemon
        omits it and the button stays hidden rather than failing `no_handler`.

        `provider-config` tells the app the `provider-*` RPCs are routable
        here, so Settings → Providers can offer Add / Remove / Check for THIS
        machine. An old daemon omits it and the page falls back to the
        copy-the-install-command text.

        `file-index` tells the client the `scan-files` RPC is routable here,
        so `@`-mentions can read the live project index off this machine
        instead of the CLI-synced copy in the DB. Feature-detecting on this
        rather than catching `no_handler` matters: the server's RPC router
        waits out a 3s grace window before returning `no_handler`, and paying
        that on every `@` against an old daemon is worse than not trying.

        `command-index` tells the client the `scan-commands` RPC is routable
        here, so the `/` menu can read the machine's live slash command and
        skill set instead of the CLI-synced copy in the DB. Same rationale as
        `file-index` for gating on the flag rather than catching `no_handler`.

        `terminal` tells the client the `pty-*` RPCs are routable here, so it
        can offer the terminal tab for THIS machine from another device. An old
        daemon omits it and the button stays hidden rather than failing
        `no_handler` on `pty-spawn`.

        `file-write` tells the client the `write-file`/`stat-file` RPCs are
        routable here, so the Files panel can show the Edit affordance. An old
        daemon omits it and the panel stays read-only rather than offering an
        Edit button that would fail `no_handler` on save.

        `git-base` tells the client the `git-show-file` RPC is routable here, so
        the Changes tab can offer the editable side-by-side/inline diff (it
        needs the HEAD baseline to diff the working file against). An old daemon
        omits it and the diff view falls back to the read-only inline diff.

        `git-write` tells the client the `git-stage`/`git-unstage`/`git-commit`
        RPCs are routable here, so the Changes tab can offer staging controls
        and the commit box. An old daemon omits it and the tab stays read-only
        rather than failing `no_handler` on the first stage click.

        `open-in` tells the client the `list-open-apps`/`open-path` RPCs are
        routable here, so the Files panel and the session header can show the
        "Open in…" menu. An old daemon omits it and the menu stays hidden
        rather than rendering an empty dropdown while `no_handler` resolves.

        `provider-usage` tells the client the `fetch-provider-usage` RPC is
        routable here — the account's rate-limit windows for any provider in
        `rpc/provider_usage.py`'s registry (Claude, Codex, Copilot), with no
        session running. An old daemon only knows `fetch-claude-usage`; the
        clients keep using that name for Claude and simply don't ask about
        the others, rather than paying the router's `no_handler` grace window.

        `agent-install` tells the client the `agent-install` /
        `agent-install-status` RPCs are routable here: this daemon can download
        a pinned build of Claude Code, Codex or OpenCode itself, so the app can
        offer an Install button instead of a command to paste. An old daemon
        omits it and the app keeps showing the command.

        `agent-models-refresh` tells the client the `refresh-agent-models` RPC
        is routable here: it returns this machine's model lists as the agent
        CLIs report them, each model with the efforts it takes, re-reading a
        CLI only if it changed. A client calls it when the new-session screen
        opens. An old daemon omits it, and the client keeps the cached lists.

        `agent-status` tells the client the `agent-status` and `agent-update`
        RPCs are routable here, and that `provider-probe` takes `background`:
        Settings → Providers can show each agent's version, offer its update,
        and follow a check that outlives one RPC. An old daemon omits it and
        the page shows none of that.

        `agent-sign-in` tells the client the `agent-sign-in*` RPCs are routable
        here (see `rpc/agent_sign_in.py`), so it can offer a Sign in button for
        Claude Code, Codex and Antigravity. An old daemon omits it and the user
        signs in with the CLI.

        `session-import` tells the client the `list-local-projects` RPC is
        routable here, that `list-local-sessions` takes a `project_id`, and that
        `import-local-session` takes a `project_dir`: the app can offer the
        agents' past sessions on this machine by project. An old daemon omits it
        and every import entry stays hidden.

        `session-history` tells the client the `read-local-session` RPC is
        routable here and that `list-local-sessions` takes `all_projects`: the
        app's History can list the sessions on this machine that aren't in Vicoa
        yet and open one. An old daemon omits it and History leaves them out.

        `system-prompt` tells the client this daemon forwards the spawn-metadata
        `system_prompt` to the agent, so an agent profile carrying custom
        instructions can be offered for this machine. This one matters more than
        most: an old daemon drops unknown metadata *silently*, so without the
        flag the agent would spawn with none of its instructions while the UI
        went on showing the profile's name — the user would just experience it
        as "this agent doesn't listen".

        `agent-commands` tells the server the sessions here have the commands a
        saved agent keeps its instructions and memory with. On an older one the
        agent isn't told of them: it would ask the user to allow a command that
        doesn't exist.
        """
        return [
            "worktree",
            "worktree-name",
            "prewarm",
            "agent-scan",
            "provider-config",
            "file-index",
            "command-index",
            "terminal",
            "file-write",
            "git-base",
            "git-write",
            "skill-manage",
            "open-in",
            "provider-usage",
            "agent-models-refresh",
            "agent-status",
            "agent-sign-in",
            "session-import",
            "session-history",
            # Only where some agent has a pinned build for this host: an
            # Install button that can only answer unsupported_platform would
            # replace the install command that works.
            *(["agent-install"] if has_build_for_this_host() else []),
            SYSTEM_PROMPT_CAPABILITY,
            WORKTREE_REQUEST_CAPABILITY,
            AGENT_COMMANDS_CAPABILITY,
        ]

    def register_machine(self) -> MachineRegistration:
        # First-run-after-upgrade: if the state file is still in the legacy
        # flat shape, migrate it to the new per-URL shape now — bucketing
        # under our own base_url when the legacy PID is gone, or under the
        # legacy PID's argv-declared URL when it's still alive. This is what
        # preserves the existing machine_id so the backend re-registers as
        # the same machine instead of provisioning a fresh row.
        migrate_legacy_flat_state(self.base_url)

        entry = self._load_entry()
        # Stamp our PID immediately so a concurrent `vicoa daemon` invocation
        # sees us as the live owner before the register round-trip completes.
        # `registered_pid` is set again only once the server has accepted us
        # (`wait_for_registered_daemon`).
        self._persist_entry({"daemon_pid": os.getpid(), "registered_pid": None})
        # Prefer the cached id; when the cache is empty (fresh install, or the
        # state file / machine row was deleted) fall back to an id derived
        # deterministically from this host's hardware GUID + API key, so the
        # same machine re-registers as the same row instead of a fresh random
        # uuid4. compute_stable_machine_id returns None when no stable hardware
        # id is readable, and register then mints the legacy uuid4.
        machine_id = entry.get("machine_id") or compute_stable_machine_id(self.api_key)
        available_agents = self._detect_available_agents()

        metadata: dict[str, Any] = {
            "cli_version": self.cli_version,
            "python_version": platform.python_version(),
            "available_agents": available_agents,
            "agent_labels": self._agent_labels(),
            "capabilities": self._capabilities(),
        }
        # The backend adds `cwd` in front of the recent folders, and the desktop
        # app starts every daemon in home: sending that would push the user's
        # last project down.
        cwd = get_project_path()
        if cwd != "~":
            metadata["cwd"] = cwd

        payload: dict[str, Any] = {
            "machine_id": machine_id,
            # Server-side dedup anchor: the backend maps (user_id, hardware_id)
            # to a stable machine row, so re-auth / key rotation (which changes
            # machine_id, since it folds in the key) still resolves to the same
            # machine. None on hosts with no readable hardware id — the backend
            # then falls back to the client-supplied machine_id.
            "hardware_id": hardware_id_hash(),
            "hostname": platform.node()[:255],
            "platform": platform.platform()[:255],
            "home_dir": str(Path.home()),
            "display_name": entry.get("display_name"),
            "metadata": metadata,
        }

        response = self._post("/api/v1/machines/register", payload)
        # Before raise_for_status: a 402 here is a plan answer, not a transport
        # failure, and letting it raise HTTPError would take the daemon down
        # with a traceback (and, on desktop, wedge setup) instead of a message
        # the user can act on.
        self._raise_for_machine_limit(response)
        response.raise_for_status()
        data = response.json()

        self.machine_id = data["machine_id"]
        self._published_agents = dict(available_agents)
        self._persist_entry(
            {
                "machine_id": self.machine_id,
                "display_name": data.get("display_name"),
                # Stamp the key fingerprint at registration so a later CLI
                # invocation under a different API key can detect the identity
                # mismatch with one local SHA256 instead of a backend round
                # trip. See `vicoa.machine_identity.decide_identity_action`.
                "api_key_fingerprint": api_key_fingerprint(self.api_key),
                # A successful registration is the only heal path for a prior
                # fatal-auth or a plan that was full: clear both stamps so the
                # daemon resumes normally once a seat or a machine frees up.
                "auth_invalid_at": None,
                "machine_limit_at": None,
                "machine_limit_detail": None,
                "machine_limit_upgrade_url": None,
                "registered_pid": os.getpid(),
            }
        )

        print(
            f"[daemon] machine registered as {self.machine_id} (hostname={data.get('hostname')})"
        )
        if self.connected_notice:
            print(self.connected_notice, flush=True)
            self.connected_notice = None
        self._notify_cloud_status("connected")

        return MachineRegistration(
            machine_id=data["machine_id"],
            display_name=data.get("display_name"),
            hostname=data.get("hostname"),
            platform=data.get("platform"),
        )

    def _register_for_run(self) -> bool:
        """False when a stop request came before the machine was registered."""
        attempt = 0
        while not self._stop_requested.is_set():
            try:
                self.register_machine()
                return True
            except RequestException as exc:
                if not self.retry_registration or _is_permanent_refusal(exc):
                    raise
                delay = full_jitter_delay(attempt)
                attempt += 1
                logger.warning(
                    "could not register this machine, retrying in %.1fs: %s",
                    delay,
                    exc,
                )
                self._stop_requested.wait(delay)
        return False

    def send_heartbeat(self) -> None:
        if not self.machine_id:
            return

        payload = {
            "metadata": {
                "last_pid": os.getpid(),
            }
        }
        try:
            response = self._post(
                f"/api/v1/machines/{self.machine_id}/heartbeat", payload
            )
            response.raise_for_status()
            self._last_heartbeat_sent = time.time()
            self._heartbeat_failures = 0
            # Server-driven cadence: while the server can see this daemon's
            # WebSocket it asks for a slow tick (the socket is the liveness
            # signal); an older server sends no field and the configured
            # interval stands. See integrations/utils/heartbeat.py.
            try:
                self._heartbeat_interval_next = next_interval_from_response(
                    response.json(), float(self.heartbeat_interval)
                )
            except ValueError:
                self._heartbeat_interval_next = float(self.heartbeat_interval)
        except RequestException as exc:
            # Soon after a failure, but backing off, so a server that keeps
            # failing isn't sent one every tick while it tries to recover.
            self._last_heartbeat_sent = time.time()
            self._heartbeat_failures += 1
            # Capped so a long outage can't overflow the float.
            doublings = min(self._heartbeat_failures - 1, 16)
            self._heartbeat_interval_next = min(
                HEARTBEAT_RETRY_FIRST_SECONDS * 2**doublings,
                float(self.heartbeat_interval),
            )
            logger.debug(
                "Heartbeat failed, next try in %.0fs: %s",
                self._heartbeat_interval_next,
                exc,
            )

    def _heartbeat_due(self) -> bool:
        return time.time() - self._last_heartbeat_sent >= self._heartbeat_interval_next

    def _spawn_time_heartbeat(self) -> None:
        """The "this machine is active" heartbeat a spawn sends, off its path.

        It used to be a blocking request (one server round trip, every spawn,
        every agent) right before the launch. Liveness does not depend on it:
        the daemon's socket is the signal and the heartbeat loop keeps ticking.
        A 401 is still recorded by ``_post`` (``_fatal_auth``) for the loop to
        act on; a credential already known to be dead fails the spawn here.
        """
        if self._fatal_auth.is_set():
            # The same error the blocking heartbeat raised here, so callers
            # keep treating it as a dead credential.
            raise AuthenticationError("agent server rejected credentials (401)")

        def beat() -> None:
            try:
                self.send_heartbeat()
            except Exception:  # noqa: BLE001 - best-effort; the loop retries
                logger.debug("spawn-time heartbeat failed", exc_info=True)

        Thread(target=beat, name="spawn-heartbeat", daemon=True).start()

    # ------------------------------------------------------------------
    # Spawn handling
    # ------------------------------------------------------------------
    def poll_for_requests(self) -> Optional[dict[str, Any]]:
        if not self.machine_id:
            return None
        try:
            response = self._post(
                f"/api/v1/machines/{self.machine_id}/spawn-requests/next",
                payload={},
            )
        except Timeout:
            logger.debug("Poll request timed out (will retry)")
            return None
        except RequestException as exc:
            logger.debug(f"Failed to poll for requests (will retry): {exc}")
            return None

        if response.status_code == 204:
            return None

        if response.status_code != 200:
            print(
                f"[daemon] unexpected response polling spawn requests: {response.status_code}"
            )
            return None

        try:
            return response.json()
        except ValueError:
            print("[daemon] failed to decode spawn request payload")
            return None

    def report_request_status(
        self,
        request_id: str,
        status: str,
        *,
        agent_instance_id: str | None = None,
        message: str | None = None,
        retry_on_missing_agent: bool = False,
        retry_timeout: float = 30.0,
    ) -> bool:
        if not self.machine_id:
            return False
        if not request_id:
            # RPC-spawned sessions (Phase 5) have no spawn-request row to
            # report against — the monitor still runs for crash-fallback.
            return False

        payload = {
            "status": status,
            "agent_instance_id": agent_instance_id,
            "message": message,
        }

        deadline = time.time() + retry_timeout if retry_on_missing_agent else None

        while True:
            try:
                response = self._patch(
                    f"/api/v1/machines/{self.machine_id}/spawn-requests/{request_id}",
                    payload,
                )
            except RequestException as exc:
                print(f"[daemon] failed to report request status: {exc}")
                return False

            if response.status_code == 200:
                return True

            if retry_on_missing_agent and response.status_code == 400:
                detail: str | None = None
                try:
                    body = response.json()
                    detail = body.get("detail") if isinstance(body, dict) else None
                except ValueError:
                    detail = None

                if detail and "agent_instance_id not found" in detail:
                    if deadline is not None and time.time() < deadline:
                        time.sleep(0.5)
                        continue
                    print(
                        "[daemon] agent instance not yet available to update spawn request"
                    )
                    return False

            print(
                f"[daemon] unexpected response when reporting status: {response.status_code}"
            )
            try:
                print(f"[daemon] response body: {response.text}")
            except Exception:
                pass
            return False

    def _update_instance_status(self, agent_instance_id: str, status: str) -> None:
        """Best-effort terminal-status update for a headless session's instance.

        Called from ``_monitor_session_process`` only when a daemon-spawned
        child exits with a NON-ZERO code — i.e. it was SIGKILLed, crashed,
        or got SIGTERM without a handler and never ran its own cleanup. A
        clean exit (code 0) means the process already set its own status
        during graceful shutdown, so we deliberately don't call this there
        — writing again would just race the process's own update.
        """
        if not agent_instance_id:
            return
        try:
            response = self._put(
                f"/api/v1/agent-instances/{agent_instance_id}/status",
                {"status": status},
            )
        except RequestException as exc:
            print(f"[daemon] failed to update instance status: {exc}")
            return
        if response.status_code == 200:
            print(f"[daemon] instance {agent_instance_id} status set to {status}")
        else:
            print(
                f"[daemon] unexpected response updating instance status: "
                f"{response.status_code}"
            )

    # ------------------------------------------------------------------
    # Session launching
    # ------------------------------------------------------------------
    #: Per-agent flag carrying the agent's *own* conversation handle, as
    #: distinct from the Vicoa instance id. Claude needs none: Vicoa pins its
    #: session id to the instance id at first launch, so `--resume <instance>`
    #: already names the transcript.
    _AGENT_SESSION_FLAG: dict[str, str] = {
        "codex": "--codex-thread-id",
        "opencode": "--acp-session-id",
        # pi/omp only ever *resolve* a session id they issued themselves, so
        # this is read back from the agent at first launch and stored on the
        # instance — never minted by Vicoa.
        **{agent_id: "--pi-session-id" for agent_id in PI_FAMILY_AGENTS},
        # agy issues the id at first launch (``init.conversation_id``); the
        # wrapper persists it and a relaunch passes ``--conversation``.
        antigravity_spec.CATALOG_ID: "--conversation-id",
    }

    def _session_process_is_running(self, instance_id: str) -> bool:
        """Whether an agent process is already serving this instance.

        Read from ``ps`` rather than from daemon-local bookkeeping on purpose:
        sessions are spawned with ``start_new_session=True`` so they outlive a
        daemon restart, which means in-memory state would miss exactly the
        long-lived processes a resume is most likely to collide with.

        Best effort — on failure we report "not running" and allow the spawn.
        A missed duplicate is recoverable; blocking every resume because the
        scan broke is not.
        """
        try:
            from vicoa.agent_processes import list_running_agents

            return any(
                (agent.session_id or "") == instance_id
                for agent in list_running_agents()
            )
        except Exception:
            logger.debug("running-agent scan failed", exc_info=True)
            return False

    def _resume_args(
        self,
        *,
        agent: str,
        session_id: str | None,
        agent_session_id: str | None,
    ) -> list[str]:
        """Flags that turn a spawn into a resume.

        Two independent things, deliberately kept separate:

        * ``--resume <instance id>`` reattaches the existing Vicoa row. Every
          wrapper needs it, because registering an id that already exists
          returns 409 for anything but a pre-allocated STARTING row.
        * the per-agent handle restores the *conversation*. It is absent when
          the previous run never recorded one, or when the agent can't reload
          — in which case the session comes back with no memory rather than
          not at all.
        """
        if not session_id:
            return []
        args = ["--resume", session_id]
        if agent_session_id:
            flag = self._AGENT_SESSION_FLAG.get(
                agent,
                "--acp-session-id" if agent in effective_acp_agents() else "",
            )
            if flag:
                args.extend([flag, agent_session_id])
        return args

    def _build_headless_command(
        self,
        *,
        directory: str,
        agent: str,
        session_id: str | None = None,
        metadata: dict[str, Any] | None = None,
        is_resuming: bool = False,
        agent_session_id: str | None = None,
    ) -> list[str]:
        cmd = self._build_headless_command_base(
            directory=directory,
            agent=agent,
            session_id=session_id,
            metadata=metadata,
        )
        # Appended once here rather than inside each of the ten per-agent branches
        # in the base builder (five frozen, five source): every wrapper takes the
        # same `--system-prompt` flag, and *how* it delivers the text is decided
        # per-agent inside the wrapper via protocol.system_prompt. Adding it here
        # means a new agent branch cannot forget it.
        system_prompt = self._extract_system_prompt(metadata)
        if system_prompt:
            cmd.extend(["--system-prompt", system_prompt])
        if is_resuming:
            cmd.extend(
                self._resume_args(
                    agent=agent,
                    session_id=session_id,
                    agent_session_id=agent_session_id,
                )
            )
        return cmd

    def _build_headless_command_base(
        self,
        *,
        directory: str,
        agent: str,
        session_id: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> list[str]:
        normalized_agent = agent

        if getattr(sys, "frozen", False):
            cmd = [
                sys.executable,
                "headless",
                "--api-key",
                self.api_key,
                "--base-url",
                self.base_url,
                "--cwd",
                directory,
                "--agent",
                normalized_agent,
                "--session-id",
                session_id or "",
            ]
            if normalized_agent == "codex":
                cmd.extend(
                    _resolved_binary_args("--codex-binary", self._resolved_cli("codex"))
                )
                auth_method = self._extract_codex_auth_method(metadata)
                if auth_method:
                    cmd.extend(["--auth-method", auth_method])
                model = self._extract_codex_model(metadata)
                if model:
                    cmd.extend(["--model", model])
                reasoning_effort = self._extract_reasoning_effort(metadata)
                if reasoning_effort is not None:
                    cmd.extend(["--reasoning-effort", reasoning_effort])
                cmd.extend(self._codex_permission_args(metadata))
                prompt = self._extract_prompt(metadata)
                if prompt:
                    cmd.extend(["--prompt", prompt])
            elif normalized_agent == "opencode":
                cmd.extend(
                    _resolved_binary_args(
                        "--opencode-command",
                        self._resolved_cli("opencode"),
                    )
                )
                agent_mode = self._extract_opencode_mode(metadata)
                if agent_mode:
                    cmd.extend(["--agent-mode", agent_mode])
                model = self._extract_opencode_model(metadata)
                if model:
                    cmd.extend(["--model", model])
                cmd.extend(self._acp_effort_args(metadata))
                prompt = self._extract_prompt(metadata)
                if prompt:
                    cmd.extend(["--prompt", prompt])
            elif normalized_agent in PI_FAMILY_AGENTS:
                model = self._extract_generic_model(metadata)
                if model:
                    cmd.extend(["--model", model])
                thinking_effort = self._extract_thinking_effort(metadata)
                if thinking_effort is not None:
                    cmd.extend(["--thinking-effort", thinking_effort])
                permission_mode = self._extract_permission_mode(
                    metadata, agent=normalized_agent
                )
                if permission_mode:
                    cmd.extend(["--permission-mode", permission_mode])
                prompt = self._extract_prompt(metadata)
                if prompt:
                    cmd.extend(["--prompt", prompt])
            elif normalized_agent == antigravity_spec.CATALOG_ID:
                model = self._extract_generic_model(metadata)
                if model:
                    cmd.extend(["--model", model])
                permission_mode = self._extract_permission_mode(
                    metadata, agent=normalized_agent
                )
                if permission_mode:
                    cmd.extend(["--permission-mode", permission_mode])
                prompt = self._extract_prompt(metadata)
                if prompt:
                    cmd.extend(["--prompt", prompt])
            elif normalized_agent in effective_acp_agents():
                model = self._extract_generic_model(metadata)
                if model:
                    cmd.extend(["--model", model])
                permission_mode = self._extract_acp_session_mode(
                    metadata, agent=normalized_agent
                )
                if permission_mode:
                    cmd.extend(["--permission-mode", permission_mode])
                cmd.extend(self._acp_effort_args(metadata))
                prompt = self._extract_prompt(metadata)
                if prompt:
                    cmd.extend(["--prompt", prompt])
            else:
                permission_mode = self._extract_permission_mode(
                    metadata, agent="claude"
                )
                cmd.extend(["--permission-mode", permission_mode or "default"])
                cmd.extend(self._claude_cli_args())
                prompt = self._extract_prompt(metadata)
                if prompt:
                    cmd.extend(["--prompt", prompt])
                allowed_tools = self._extract_tool_list(metadata, "allowed_tools")
                if allowed_tools:
                    cmd.extend(["--allowed-tools", allowed_tools])
                disallowed_tools = self._extract_tool_list(metadata, "disallowed_tools")
                if disallowed_tools:
                    cmd.extend(["--disallowed-tools", disallowed_tools])
                model = self._extract_claude_model(metadata)
                if model:
                    cmd.extend(["--model", model])
                thinking_effort = self._extract_thinking_effort(metadata)
                if thinking_effort is not None:
                    cmd.extend(["--thinking-effort", thinking_effort])
                if self._extract_enable_thinking(metadata):
                    cmd.append("--enable-thinking")
            return cmd

        if normalized_agent == "codex":
            # Native codex app-server is the only supported codex backend.
            # Route through the `headless` subcommand — identical to the frozen
            # bundle above and to every other agent — so codex has a single
            # spawn path with no frozen/source divergence. cli.py maps
            # `--agent codex` to integrations.headless.codex_native. The legacy
            # ACP adapter modules (``integrations.headless.codex_acp``,
            # ``vicoa.agents.codex_acp``) remain on disk only for the helper
            # imports codex_native reuses; they are no longer spawned.
            cmd = [
                sys.executable,
                "-m",
                "vicoa.cli",
                "headless",
                "--api-key",
                self.api_key,
                "--base-url",
                self.base_url,
                "--cwd",
                directory,
                "--agent",
                "codex",
            ]
            cmd.extend(
                _resolved_binary_args("--codex-binary", self._resolved_cli("codex"))
            )
            if session_id:
                cmd.extend(["--session-id", session_id])
            auth_method = self._extract_codex_auth_method(metadata)
            if auth_method:
                cmd.extend(["--auth-method", auth_method])
            model = self._extract_codex_model(metadata)
            if model:
                cmd.extend(["--model", model])
            reasoning_effort = self._extract_reasoning_effort(metadata)
            if reasoning_effort is not None:
                cmd.extend(["--reasoning-effort", reasoning_effort])
            cmd.extend(self._codex_permission_args(metadata))
            prompt = self._extract_prompt(metadata)
            if prompt:
                cmd.extend(["--prompt", prompt])
            return cmd

        if normalized_agent == "opencode":
            cmd = [
                sys.executable,
                "-m",
                "integrations.headless.opencode_acp",
                "--api-key",
                self.api_key,
                "--base-url",
                self.base_url,
                "--project-path",
                directory,
                "--name",
                "OpenCode",
            ]
            # Pass the resolved path, not the bare name: the child inherits
            # this daemon's PATH, which is exactly the one that could not find
            # an installer-placed binary in the first place.
            if opencode_cli := self._resolved_cli("opencode"):
                cmd.extend(["--opencode-command", opencode_cli])
            if session_id:
                cmd.extend(["--session-id", session_id])
            agent_mode = self._extract_opencode_mode(metadata)
            if agent_mode:
                cmd.extend(["--agent-mode", agent_mode])
            model = self._extract_opencode_model(metadata)
            if model:
                cmd.extend(["--model", model])
            cmd.extend(self._acp_effort_args(metadata))
            prompt = self._extract_prompt(metadata)
            if prompt:
                cmd.extend(["--prompt", prompt])
            return cmd

        if normalized_agent in PI_FAMILY_AGENTS:
            pi_spec = PI_FAMILY_AGENTS[normalized_agent]
            cmd = [
                sys.executable,
                "-m",
                "integrations.headless.pi_native",
                "--agent",
                normalized_agent,
                "--api-key",
                self.api_key,
                "--base-url",
                self.base_url,
                "--project-path",
                directory,
                "--name",
                pi_spec.display_name,
            ]
            if session_id:
                cmd.extend(["--session-id", session_id])
            model = self._extract_generic_model(metadata)
            if model:
                cmd.extend(["--model", model])
            thinking_effort = self._extract_thinking_effort(metadata)
            if thinking_effort is not None:
                cmd.extend(["--thinking-effort", thinking_effort])
            permission_mode = self._extract_permission_mode(
                metadata, agent=normalized_agent
            )
            if permission_mode:
                cmd.extend(["--permission-mode", permission_mode])
            prompt = self._extract_prompt(metadata)
            if prompt:
                cmd.extend(["--prompt", prompt])
            return cmd

        if normalized_agent == antigravity_spec.CATALOG_ID:
            cmd = [
                sys.executable,
                "-m",
                "integrations.headless.antigravity",
                "--api-key",
                self.api_key,
                "--base-url",
                self.base_url,
                "--project-path",
                directory,
                "--name",
                antigravity_spec.DISPLAY_NAME,
            ]
            if session_id:
                cmd.extend(["--session-id", session_id])
            model = self._extract_generic_model(metadata)
            if model:
                cmd.extend(["--model", model])
            permission_mode = self._extract_permission_mode(
                metadata, agent=normalized_agent
            )
            if permission_mode:
                cmd.extend(["--permission-mode", permission_mode])
            prompt = self._extract_prompt(metadata)
            if prompt:
                cmd.extend(["--prompt", prompt])
            return cmd

        if normalized_agent in effective_acp_agents():
            spec = effective_acp_agents()[normalized_agent]
            cmd = [
                sys.executable,
                "-m",
                "integrations.headless.generic_acp",
                "--agent",
                normalized_agent,
                "--api-key",
                self.api_key,
                "--base-url",
                self.base_url,
                "--project-path",
                directory,
                "--name",
                spec.display_name,
            ]
            if session_id:
                cmd.extend(["--session-id", session_id])
            model = self._extract_generic_model(metadata)
            if model:
                cmd.extend(["--model", model])
            permission_mode = self._extract_acp_session_mode(
                metadata, agent=normalized_agent
            )
            if permission_mode:
                cmd.extend(["--permission-mode", permission_mode])
            cmd.extend(self._acp_effort_args(metadata))
            prompt = self._extract_prompt(metadata)
            if prompt:
                cmd.extend(["--prompt", prompt])
            return cmd

        cmd = [
            sys.executable,
            "-m",
            "vicoa.cli",
            "headless",
            "--api-key",
            self.api_key,
            "--base-url",
            self.base_url,
            "--cwd",
            directory,
            "--name",
            self._agent_display_name(normalized_agent),
            "--agent",
            normalized_agent,
        ]
        if session_id:
            cmd.extend(["--session-id", session_id])
        permission_mode = self._extract_permission_mode(metadata, agent="claude")
        if permission_mode:
            cmd.extend(["--permission-mode", permission_mode])
        else:
            cmd.extend(["--permission-mode", "default"])
        cmd.extend(self._claude_cli_args())
        prompt = self._extract_prompt(metadata)
        if prompt:
            cmd.extend(["--prompt", prompt])
        allowed_tools = self._extract_tool_list(metadata, "allowed_tools")
        if allowed_tools:
            cmd.extend(["--allowed-tools", allowed_tools])
        disallowed_tools = self._extract_tool_list(metadata, "disallowed_tools")
        if disallowed_tools:
            cmd.extend(["--disallowed-tools", disallowed_tools])
        model = self._extract_claude_model(metadata)
        if model:
            cmd.extend(["--model", model])
        thinking_effort = self._extract_thinking_effort(metadata)
        if thinking_effort is not None:
            cmd.extend(["--thinking-effort", thinking_effort])
        if self._extract_enable_thinking(metadata):
            cmd.append("--enable-thinking")
        return cmd

    def _normalize_agent(self, agent: str | None) -> str:
        if not agent:
            return "claude"

        normalized = str(agent).strip().lower()
        alias_map = {
            "claude": "claude",
            "claude code": "claude",
            "codex": "codex",
            "opencode": "opencode",
            **{agent_id: agent_id for agent_id in effective_acp_agents()},
            **{agent_id: agent_id for agent_id in PI_FAMILY_AGENTS},
            antigravity_spec.CATALOG_ID: antigravity_spec.CATALOG_ID,
            # Display-name spellings clients may send instead of the id.
            "oh my pi": "omp",
            "oh-my-pi": "omp",
            "agy": antigravity_spec.CATALOG_ID,
            "antigravity cli": antigravity_spec.CATALOG_ID,
        }

        resolved = alias_map.get(normalized)
        if resolved is None:
            known = ", ".join(
                [
                    "claude",
                    "codex",
                    "opencode",
                    *effective_acp_agents(),
                    *PI_FAMILY_AGENTS,
                    antigravity_spec.CATALOG_ID,
                ]
            )
            raise ValueError(f"agent must be one of: {known}")
        return resolved

    def _check_agent_installation(self, agent: str) -> str | None:
        """Return an error message when the requested agent is unavailable."""
        if agent == "claude":
            if self._resolved_cli("claude"):
                return None
            if self._claude_is_npm_shim_only():
                return _CLAUDE_NPM_SHIM_ON_WINDOWS
            return "Claude Code CLI ('claude') is not installed or not on PATH."

        if agent == "opencode":
            if self._resolved_cli("opencode"):
                return None
            return "OpenCode CLI ('opencode') is not installed or not on PATH."

        if agent == "codex":
            # Native ``codex app-server`` is the only supported backend.
            # The codex-acp adapter modules remain on disk for rollback but
            # aren't part of the install precheck anymore.
            if self._resolved_cli("codex"):
                return None
            return (
                "Codex CLI ('codex') is not installed or not on PATH. "
                "Install from https://developers.openai.com/codex/cli."
            )

        pi_spec = PI_FAMILY_AGENTS.get(agent)
        if pi_spec is not None:
            from integrations.headless.pi_family.spec import (
                check_runtime_requirements,
            )

            # More than a PATH lookup: omp runs on Bun and hard-fails at
            # startup below 1.3.14, which without this check surfaces to the
            # user as an unexplained "exited with code 1" after a session row
            # already exists.
            return check_runtime_requirements(
                pi_spec, which=_find_cli_in_common_locations
            )

        if agent == antigravity_spec.CATALOG_ID:
            # ~/.local/bin is on find_npm_cli's list already; the version gate
            # is the real check — driver mode only exists from 1.1.15.
            return antigravity_spec.check_runtime_requirements(
                which=_find_cli_in_common_locations
            )

        spec = effective_acp_agents().get(agent)
        if spec is not None:
            # PATH/npm locations (find_npm_cli) plus the spec's extra_dirs
            # (e.g. kimi-code's ~/.kimi-code/bin, which isn't on PATH).
            if resolve_agent_binary(spec, which=_find_cli_in_common_locations):
                return None
            tried = "', '".join(spec.binaries)
            return (
                f"{spec.display_name} CLI ('{tried}') is not installed or not "
                f"on PATH. {spec.install_hint}"
            )

        return f"Unsupported agent '{agent}' requested"

    def _agent_display_name(self, agent: str) -> str:
        if agent == "codex":
            return "Codex"
        if agent == "opencode":
            return "OpenCode"
        spec = effective_acp_agents().get(agent)
        if spec is not None:
            return spec.display_name
        pi_spec = PI_FAMILY_AGENTS.get(agent)
        if pi_spec is not None:
            return pi_spec.display_name
        if agent == antigravity_spec.CATALOG_ID:
            return antigravity_spec.DISPLAY_NAME
        return "Claude Code"

    def _extract_tool_list(
        self, metadata: dict[str, Any] | None, key: str
    ) -> str | None:
        if not metadata:
            return None
        value = metadata.get(key)
        if not value:
            return None
        if isinstance(value, str):
            return value
        if isinstance(value, list):
            cleaned = [str(item).strip() for item in value if str(item).strip()]
            if cleaned:
                return ",".join(cleaned)
        return None

    def _extract_prompt(self, metadata: dict[str, Any] | None) -> str | None:
        if not metadata:
            return None
        prompt = metadata.get("prompt") or metadata.get("initial_prompt")
        if isinstance(prompt, str) and prompt.strip():
            return prompt
        return None

    def _extract_system_prompt(self, metadata: dict[str, Any] | None) -> str | None:
        """Custom instructions from an agent profile (collaboration P1).

        Agent-agnostic on purpose: every wrapper takes the same flag and picks its
        own delivery channel (``protocol.system_prompt``), so nothing here needs to
        know which agent is being spawned.
        """
        if not metadata:
            return None
        value = metadata.get("system_prompt")
        if isinstance(value, str) and value.strip():
            return value
        return None

    def _extract_generic_model(self, metadata: dict[str, Any] | None) -> str | None:
        """Model id passthrough for the generic ACP agents.

        Catalog model lists for these agents are UI hints; the wrapper
        applies the value best-effort via the agent's ACP model config
        option, so no daemon-side enum validation is needed."""
        if not metadata:
            return None
        value = metadata.get("model")
        if isinstance(value, str) and value.strip():
            return value.strip()
        return None

    def _extract_acp_session_mode(
        self, metadata: dict[str, Any] | None, *, agent: str
    ) -> str | None:
        """Initial ACP session mode for a generic ACP agent.

        Agents the catalog describes (cursor, gemini) keep the enum validation
        of `_extract_permission_mode`. Agents it cannot describe — a
        machine-local provider from `~/.vicoa/config.json`, or a built-in with
        no static mode list (copilot, kimi, hermes) — only advertise their
        modes at session/new, so the id is passed through and the wrapper
        validates it against the live `availableModes`
        (`acp_base._apply_initial_mode`), logging rather than failing on a
        miss. Without this, a mode picked from the machine's cached list
        (`machine_agent_models.modes`) would be dropped here silently.
        """
        if agent in PERMISSION_MODES:
            return self._extract_permission_mode(metadata, agent=agent)
        if not metadata:
            return None
        value = metadata.get("permission_mode")
        if not isinstance(value, str):
            return None
        normalized = value.strip()
        return normalized or None

    def _extract_permission_mode(
        self, metadata: dict[str, Any] | None, *, agent: str
    ) -> str | None:
        """Return a canonical `permission_mode` for the given agent.

        Returns None when the field is absent or empty (caller picks a default).
        Raises ValueError when the value is present-but-not-in-the-per-agent
        enum — spawn-session catches this and surfaces it as an RPC error so
        the daemon never ships through a mode it can't translate.
        """
        if not metadata:
            return None
        value = metadata.get("permission_mode")
        if not isinstance(value, str):
            return None
        normalized = value.strip()
        if not normalized:
            return None

        allowed = PERMISSION_MODES.get(agent)
        if allowed is None:
            # Agents without a permission_mode knob (e.g. opencode) silently
            # ignore the field; this lets a forward-compat client send a
            # shared persistence shape without per-agent branching.
            return None

        if accepts_permission_mode(agent, normalized):
            return normalized

        # Back-compat aliases — pre-v2 clients sent these forms. Drop once
        # both web and mobile ship the v2 selection key (§3.5).
        if agent == "claude":
            alias_map = {
                "accept_edits": "acceptEdits",
                "accept-edits": "acceptEdits",
                "accept": "acceptEdits",
                "bypass": "bypassPermissions",
                "plan mode": "plan",
            }
            aliased = alias_map.get(normalized.lower())
            if aliased is not None and aliased in allowed:
                return aliased

        if agent == "codex":
            # Catalog 2026-06-05-2 → -3 dropped `plan` from codex. Old
            # in-memory clients keep sending it until they refresh the
            # catalog; silently fall back to `default` so spawn doesn't
            # fail mid-rollout. Drop once min_client_version covers it.
            if normalized == "plan":
                return "default"

        raise ValueError(f"Invalid permission_mode {normalized!r} for agent {agent!r}")

    def _codex_permission_args(self, metadata: dict[str, Any] | None) -> list[str]:
        mode = self._extract_permission_mode(metadata, agent="codex")
        args = ["--permission-mode", mode] if mode else []
        if metadata and metadata.get("unattended") is True:
            args.append("--unattended")
        return args

    def _extract_thinking_effort(self, metadata: dict[str, Any] | None) -> str | None:
        """Return the `thinking_effort` value (Claude, pi/omp, ACP) or None.

        Checked for shape only (`is_valid_effort_id`), not against a list this
        daemon was built with: the CLI adds efforts per model faster than Vicoa
        ships, the pickers only offer what the machine's CLI listed, and the
        CLI itself refuses one it doesn't take.
        """
        if not metadata:
            return None
        value = metadata.get("thinking_effort")
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError(f"Invalid thinking_effort {value!r}: must be a string")
        normalized = value.strip()
        if not normalized:
            return None
        if not is_valid_effort_id(normalized):
            raise ValueError(f"Invalid thinking_effort {normalized!r}")
        return normalized

    def _extract_reasoning_effort(self, metadata: dict[str, Any] | None) -> str | None:
        """Return a Codex `reasoning_effort` value or None when absent.

        Shape-checked only, as `_extract_thinking_effort`.
        """
        if not metadata:
            return None
        value = metadata.get("reasoning_effort")
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError(f"Invalid reasoning_effort {value!r}: must be a string")
        normalized = value.strip()
        if not normalized:
            return None
        if not is_valid_effort_id(normalized):
            raise ValueError(f"Invalid reasoning_effort {normalized!r}")
        return normalized

    def _acp_effort_args(self, metadata: dict[str, Any] | None) -> list[str]:
        """``--thinking-effort`` for an ACP agent (OpenCode or generic).

        The wrapper sets it through the agent's ``thought_level`` config option
        and skips a value the agent doesn't offer.
        """
        effort = self._extract_thinking_effort(metadata)
        return ["--thinking-effort", effort] if effort else []

    def _extract_opencode_mode(self, metadata: dict[str, Any] | None) -> str | None:
        if not metadata:
            return None

        value = metadata.get("agent_mode") or metadata.get("opencode_agent_mode")
        if not isinstance(value, str):
            return None

        normalized = value.strip().lower()
        if normalized in {"build", "plan"}:
            return normalized
        return None

    def _extract_claude_model(self, metadata: dict[str, Any] | None) -> str | None:
        """Return a Claude model id from metadata; empty / non-string → None.

        Catalog membership is intentionally NOT enforced — the agent CLI is
        the source of truth (plan §3.9), so a backend deploy can add
        `claude-opus-4-9` to the catalog and clients pick it without every
        user's daemon needing to redeploy.
        """
        if not metadata:
            return None
        value = metadata.get("model")
        if isinstance(value, str) and value.strip():
            return value.strip()
        return None

    def _extract_codex_model(self, metadata: dict[str, Any] | None) -> str | None:
        """Return a codex model id from metadata. Same non-validating shape
        as Claude; the codex CLI is the source of truth."""
        if not metadata:
            return None
        value = metadata.get("model")
        if isinstance(value, str) and value.strip():
            return value.strip()
        return None

    def _extract_opencode_model(self, metadata: dict[str, Any] | None) -> str | None:
        if not metadata:
            return None

        value = metadata.get("model") or metadata.get("opencode_model")
        if isinstance(value, str) and value.strip():
            return value.strip()
        return None

    def _extract_codex_acp_command(self, metadata: dict[str, Any] | None) -> str | None:
        if not metadata:
            return None
        value = metadata.get("codex_acp_command") or metadata.get("codexAcpCommand")
        if isinstance(value, str) and value.strip():
            return value.strip()
        return None

    def _extract_codex_auth_method(self, metadata: dict[str, Any] | None) -> str | None:
        if not metadata:
            return None
        value = metadata.get("auth_method") or metadata.get("codex_auth_method")
        if not isinstance(value, str):
            return None
        normalized = value.strip().lower()
        if normalized in {"chatgpt", "codex-api-key", "openai-api-key"}:
            return normalized
        return None

    def _validate_session_metadata(
        self, agent: str, metadata: dict[str, Any] | None
    ) -> None:
        """Eagerly run per-agent structural validation.

        Called before any filesystem / install / Popen work so the daemon
        returns a clean `{"error": ...}` synchronously on bad metadata
        (plans/new-session-model-selection.md §3.9).
        """
        self._extract_permission_mode(metadata, agent=agent)
        if agent == "claude":
            self._extract_thinking_effort(metadata)
        elif agent == "codex":
            self._extract_reasoning_effort(metadata)

    def _extract_enable_thinking(self, metadata: dict[str, Any] | None) -> bool:
        if not metadata:
            return True
        value = metadata.get("enable_thinking")
        if value is None:
            return True
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            return value.strip().lower() not in {"false", "0", "no", "off"}
        return bool(value)

    def _session_stderr_path(self, session_id: str) -> Path:
        """On-disk stderr log for a spawned headless session."""
        return Path.home() / ".vicoa" / "session_stderr" / f"{session_id}.log"

    def _open_session_stderr(self, session_id: str):
        """Open a per-session file for the spawned child's stderr.

        Replaces ``stderr=DEVNULL`` so a headless runner that dies during
        startup (rejected model, missing dependency, auth failure) leaves its
        traceback on disk instead of vanishing — the single biggest reason a
        codex spawn shows up as ``instance_never_registered`` with no clue why.
        A plain file (not the daemon's inherited pipes) preserves the desktop
        survival property: the child holds its own dup'd fd and outlives a
        daemon/app exit. Falls back to DEVNULL if the path can't be opened, so
        diagnostics can never block a spawn.
        """
        try:
            path = self._session_stderr_path(session_id)
            path.parent.mkdir(parents=True, exist_ok=True)
            with contextlib.suppress(OSError):
                # During an agent switch another process still writes to it.
                path.unlink(missing_ok=True)
            return open(path, "wb")
        except Exception as exc:  # noqa: BLE001 - diagnostics must never block spawn
            logger.debug("could not open stderr log for %s: %s", session_id, exc)
            return subprocess.DEVNULL

    def _launch_session_process(
        self,
        command: list[str],
        *,
        cwd: str,
        env: dict[str, str],
        session_id: str,
        stdin_pipe: bool = False,
    ) -> subprocess.Popen[bytes]:
        """Start a headless session child, detached from the daemon.

        The one launch both spawn paths share (the app's ``spawn-session`` RPC
        and the queued spawn requests ``vicoa session start`` files), so the
        detach flags can't drift between them again.

        stdio is detached too. Inheriting the daemon's stdout/stderr ties the
        child to the desktop shell's pipes: quitting the app closes them and
        the otherwise-detached session dies on its next write (BrokenPipeError).
        stdin/stdout go to DEVNULL; stderr goes to the per-session file (owned
        by the OS, not the app, so the child still outlives a daemon/app exit)
        so a startup crash is captured instead of lost.
        """
        stderr_log = self._open_session_stderr(session_id)
        try:
            return subprocess.Popen(
                command,
                cwd=cwd,
                env=env,
                # A standby reads its go line here (vicoa.standby); the pipe
                # closing with the daemon is what ends an unadopted one.
                stdin=subprocess.PIPE if stdin_pipe else subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=stderr_log,
                start_new_session=True,
                creationflags=_session_creationflags(),
            )
        finally:
            # The child holds its own dup'd fd now; drop the daemon's copy
            # (the DEVNULL fallback is a bare int with nothing to close).
            if not isinstance(stderr_log, int):
                stderr_log.close()

    def _read_session_stderr_tail(self, session_id: str, max_bytes: int = 4000) -> str:
        """Last few KB of a session's captured stderr, for crash diagnostics."""
        try:
            path = self._session_stderr_path(session_id)
            if not path.exists():
                return ""
            data = path.read_bytes()[-max_bytes:]
            return data.decode("utf-8", errors="replace").strip()
        except Exception:  # noqa: BLE001 - best-effort read
            return ""

    def _monitor_session_process(
        self,
        *,
        request_id: str,
        session_id: str,
        process: subprocess.Popen[Any],
    ) -> None:
        """Monitor a running headless process and report its completion status."""
        try:
            return_code: int | None = None
            try:
                return_code = process.wait()
            except Exception as exc:
                self.report_request_status(
                    request_id,
                    "error",
                    agent_instance_id=session_id,
                    message=str(exc),
                )
                return
            if return_code == 0:
                self.report_request_status(
                    request_id,
                    "success",
                    agent_instance_id=session_id,
                    message="Session completed successfully",
                )
            else:
                stderr_tail = self._read_session_stderr_tail(session_id)
                message = (
                    "Headless session exited with code "
                    f"{_describe_exit_code(return_code)}"
                )
                if stderr_tail:
                    # The child's dying words — a startup crash (rejected model,
                    # missing dep, auth failure) that DEVNULL used to swallow.
                    # Log the full tail for post-mortem; append only its last
                    # line to the reported status so the message stays short.
                    logger.warning(
                        "[daemon] session %s exited with code %s; stderr tail:\n%s",
                        session_id,
                        return_code,
                        stderr_tail,
                    )
                    message = f"{message}: {stderr_tail.splitlines()[-1][:300]}"
                self.report_request_status(
                    request_id,
                    "error",
                    agent_instance_id=session_id,
                    message=message,
                )
                # Non-zero exit = SIGKILL / crash / SIGTERM-without-handler:
                # the process never ran its own cleanup, so the agent
                # instance is still stuck in a live status. Set a terminal
                # one as the fallback. Negative codes are signal deaths
                # (-15 SIGTERM, -9 SIGKILL) → KILLED; positive codes are
                # error exits → FAILED. Exit code 0 is intentionally NOT
                # handled here — a clean exit means the process already
                # set its own status during graceful shutdown.
                fallback_status = (
                    "KILLED"
                    if return_code is not None and return_code < 0
                    else "FAILED"
                )
                self._update_instance_status(session_id, fallback_status)
        finally:
            self._active_request_ids.discard(request_id)

    # ------------------------------------------------------------------
    # Remote terminal (pty-* over the cloud relay)
    # ------------------------------------------------------------------
    def _ensure_terminal_service(self) -> TerminalBackend:
        """Build the terminal backend + output coalescer on first remote pty use."""
        with self._terminal_lock:
            if self._terminal_service is None:
                coalescer = TerminalOutputCoalescer(
                    on_output=self._emit_pty_output,
                    on_exit=self._emit_pty_exit,
                )
                service = create_terminal_backend(self.base_url)
                # Reader threads → coalescer → upstream push. Coalescing folds a
                # burst into few frames so the relay's 256-frame outbox can't be
                # blown by a chatty terminal.
                service.bind(on_output=coalescer.handle, on_exit=coalescer.mark_exit)
                self._pty_coalescer = coalescer
                self._terminal_service = service
            return self._terminal_service

    def _emit_pty_output(self, pty_id: str, data: bytes, offset: int) -> None:
        client = self._ws_client
        if client is not None:
            client.push_frame(
                {
                    "type": "pty-output",
                    "pty_id": pty_id,
                    "data": base64.b64encode(data).decode("ascii"),
                    "offset": offset,
                }
            )

    def _emit_pty_exit(self, pty_id: str, exit_code: int | None) -> None:
        client = self._ws_client
        if client is not None:
            client.push_frame(
                {"type": "pty-exit", "pty_id": pty_id, "exit_code": exit_code}
            )

    def kill_remote_terminals(self) -> None:
        service = self._terminal_service
        if service is None:
            return
        try:
            service.kill_all()
        except Exception:
            logger.exception("killing remote terminals failed")

    def _shutdown_terminals(self) -> None:
        """Hosted ptys keep running for a reconnecting client; their leases end
        them if none comes back."""
        with self._terminal_lock:
            service = self._terminal_service
            coalescer = self._pty_coalescer
            self._terminal_service = None
            self._pty_coalescer = None
        if service is not None:
            try:
                service.shutdown()
            except Exception:
                logger.exception("terminal service shutdown failed")
        if coalescer is not None:
            try:
                coalescer.shutdown()
            except Exception:
                logger.exception("pty coalescer shutdown failed")

    def _handle_rpc_request(self, frame: dict[str, Any]) -> dict[str, Any]:
        """Dispatch an `rpc-request` frame to its handler (§2.8, Phase 5)."""
        method = frame.get("method")
        if method in PTY_RPC_METHODS:
            # Terminal opened on this machine from another device. Output is not
            # returned here — it streams back as `pty-output`/`pty-exit` frames
            # via the coalescer + `SpawnRequestWsClient.push_frame`.
            result = handle_pty_rpc(
                self._ensure_terminal_service(),
                str(method),
                frame.get("params") or {},
            )
            return (
                result
                if result is not None
                else {"error": f"unknown RPC method: {method}"}
            )
        if method == "spawn-session":
            return self.spawn_session_rpc(frame)
        if method == TAKE_OVER_METHOD:
            return self.take_over_session_rpc(frame.get("params") or {})
        if method == "prewarm-session":
            return self.prewarm_session_rpc(frame)
        if method == "list-local-sessions":
            return self.list_local_sessions_rpc(frame.get("params") or {})
        if method == "list-local-projects":
            return self.list_local_projects_rpc(frame.get("params") or {})
        if method == "read-local-session":
            return self.read_local_session_rpc(frame.get("params") or {})
        if method == "import-local-session":
            return self.import_local_session_rpc(frame.get("params") or {})
        if method == "list-files":
            from vicoa.rpc import file_ops

            return file_ops.list_files(**(frame.get("params") or {}))
        if method == "read-file":
            from vicoa.rpc import file_ops

            return file_ops.read_file(**(frame.get("params") or {}))
        if method == "read-file-range":
            from vicoa.rpc import file_ops

            return file_ops.read_file_range(**(frame.get("params") or {}))
        if method == "stat-file":
            from vicoa.rpc import file_ops

            return file_ops.stat_file(**(frame.get("params") or {}))
        if method == "write-file":
            from vicoa.rpc import file_ops

            return file_ops.write_file(**(frame.get("params") or {}))
        if method == "scan-files":
            from vicoa.rpc import file_index

            return file_index.scan_files(**(frame.get("params") or {}))
        if method == "scan-commands":
            from vicoa.rpc import command_index

            return command_index.scan_commands(**(frame.get("params") or {}))
        if method == "list-skills":
            from vicoa.rpc import skills_ops

            return skills_ops.list_skills(**(frame.get("params") or {}))
        if method == "get-skill":
            from vicoa.rpc import skills_ops

            return skills_ops.get_skill(**(frame.get("params") or {}))
        if method == "install-skill":
            from vicoa.rpc import skills_ops

            return skills_ops.install_skill(**(frame.get("params") or {}))
        if method == "uninstall-skill":
            from vicoa.rpc import skills_ops

            return skills_ops.uninstall_skill(**(frame.get("params") or {}))
        if method == "plugin-catalog":
            from vicoa.rpc import plugin_ops

            return plugin_ops.plugin_catalog(**(frame.get("params") or {}))
        if method == "plugin-list":
            from vicoa.rpc import plugin_ops

            return plugin_ops.plugin_list(**(frame.get("params") or {}))
        if method == "plugin-install":
            from vicoa.rpc import plugin_ops

            return plugin_ops.install_plugin(**(frame.get("params") or {}))
        if method == "plugin-remove":
            from vicoa.rpc import plugin_ops

            return plugin_ops.remove_plugin(**(frame.get("params") or {}))
        if method == "plugin-enable":
            from vicoa.rpc import plugin_ops

            return plugin_ops.set_plugin_enabled(**(frame.get("params") or {}))
        if method == "plugin-set-enabled":
            from vicoa.rpc import plugin_ops

            return plugin_ops.set_plugins_enabled(**(frame.get("params") or {}))
        if method == "plugin-trust-grant":
            from vicoa.rpc import plugin_ops

            return plugin_ops.grant_plugin_trust(**(frame.get("params") or {}))
        if method == "plugin-file":
            from vicoa.rpc import plugin_ops

            return plugin_ops.plugin_file(**(frame.get("params") or {}))
        if method == "plugin-data-read":
            from vicoa.rpc import plugin_ops

            return plugin_ops.plugin_data_read(**(frame.get("params") or {}))
        if method == "plugin-settings-get":
            from vicoa.rpc import plugin_ops

            return plugin_ops.plugin_settings_get(**(frame.get("params") or {}))
        if method == "plugin-settings-set":
            from vicoa.rpc import plugin_ops

            return plugin_ops.plugin_settings_set(**(frame.get("params") or {}))
        if method == "plugin-reload":
            from vicoa.rpc import plugin_ops

            return plugin_ops.reload_plugin(**(frame.get("params") or {}))
        if method == "plugin-log":
            from vicoa.rpc import plugin_ops

            return plugin_ops.plugin_log(**(frame.get("params") or {}))
        if method == "plugin-logs-read":
            from vicoa.rpc import plugin_ops

            return plugin_ops.plugin_logs_read(**(frame.get("params") or {}))
        if method == "plugin-link":
            from vicoa.rpc import plugin_ops

            return plugin_ops.link_plugin(**(frame.get("params") or {}))
        if method == "git-status":
            from vicoa.rpc import git_ops

            return git_ops.git_status(**(frame.get("params") or {}))
        if method == "git-identity":
            from vicoa.rpc import git_ops

            return git_ops.git_identity(**(frame.get("params") or {}))
        if method == "git-diff":
            from vicoa.rpc import git_ops

            return git_ops.git_diff(**(frame.get("params") or {}))
        if method == "git-log":
            from vicoa.rpc import git_ops

            return git_ops.git_log(**(frame.get("params") or {}))
        if method == "git-commit-files":
            from vicoa.rpc import git_ops

            return git_ops.git_commit_files(**(frame.get("params") or {}))
        if method == "git-commit-diff":
            from vicoa.rpc import git_ops

            return git_ops.git_commit_diff(**(frame.get("params") or {}))
        if method == "git-show-file":
            from vicoa.rpc import git_ops

            return git_ops.git_show_file(**(frame.get("params") or {}))
        if method == "git-repos":
            from vicoa.rpc import git_compare

            return git_compare.git_repos(**(frame.get("params") or {}))
        if method == "git-branches":
            from vicoa.rpc import git_compare

            return git_compare.git_branches(**(frame.get("params") or {}))
        if method == "git-compare":
            from vicoa.rpc import git_compare

            return git_compare.git_compare(**(frame.get("params") or {}))
        if method == "git-compare-diff":
            from vicoa.rpc import git_compare

            return git_compare.git_compare_diff(**(frame.get("params") or {}))
        if method == "git-stage":
            from vicoa.rpc import git_ops

            return git_ops.git_stage(**(frame.get("params") or {}))
        if method == "git-unstage":
            from vicoa.rpc import git_ops

            return git_ops.git_unstage(**(frame.get("params") or {}))
        if method == "git-commit":
            from vicoa.rpc import git_ops

            return git_ops.git_commit(**(frame.get("params") or {}))
        if method == "github-pr-list":
            from vicoa.rpc import github_ops

            return github_ops.github_pr_list(**(frame.get("params") or {}))
        if method == "git-worktree-list":
            from vicoa.rpc import worktree_ops

            return worktree_ops.list_worktrees(**(frame.get("params") or {}))
        if method == "git-worktree-check-name":
            from vicoa.rpc import worktree_ops

            return worktree_ops.check_worktree_name(**(frame.get("params") or {}))
        if method == "git-worktree-remove":
            from vicoa.rpc import worktree_ops

            params = frame.get("params") or {}
            # Teardown runs here (the app-driven removal), not in `remove_worktree`
            # itself, so the launch-failure `_rollback_worktree` — which calls
            # `remove_worktree` directly — never tears down a worktree whose setup
            # never ran. Best-effort + non-fatal: a bad teardown must not block
            # the removal.
            self._run_worktree_teardown_best_effort(params)
            removed = worktree_ops.remove_worktree(**params)
            if "error" not in removed and isinstance(params.get("worktree_path"), str):
                from vicoa.rpc.worktree_setup import clear_setup_record

                clear_setup_record(params["worktree_path"])
            return removed
        if method == "worktree-setup-status":
            from vicoa.rpc.worktree_setup import read_setup_status

            worktree_path = (frame.get("params") or {}).get("worktree_path")
            if not isinstance(worktree_path, str) or not worktree_path.strip():
                return {"error": "worktree-setup-status requires a worktree_path"}
            return read_setup_status(worktree_path)
        if method == "worktree-trust-grant":
            return self._grant_worktree_trust(frame.get("params") or {})
        if method == "worktree-run-setup":
            return self._run_worktree_setup_background(frame.get("params") or {})
        if method == "list-open-apps":
            from vicoa.rpc import open_ops

            return open_ops.list_open_apps()
        if method == "open-path":
            from vicoa.rpc import open_ops

            return open_ops.open_path(**(frame.get("params") or {}))
        if method == "scan-agents":
            return self.scan_agents_rpc()
        if method == "agent-install":
            return self.agent_install_rpc(frame.get("params") or {})
        if method == "agent-install-status":
            return self.agent_install_status_rpc(frame.get("params") or {})
        if method == "provider-list":
            from vicoa.rpc import provider_ops

            return provider_ops.provider_list()
        if method == "provider-add":
            from vicoa.rpc import provider_ops

            result = self._after_provider_change(
                provider_ops.provider_add(**(frame.get("params") or {}))
            )
            if "error" not in result:
                # Warm the picker's model/mode cache for the agent just added.
                # Add is an explicit click, so paying the agent's cold start
                # here is fine — but in the background: the row comes back
                # first, the picker fills in once the probe answers.
                self._provider_checks.start(str(result.get("id")))
            return result
        if method == "provider-remove":
            from vicoa.rpc import provider_ops

            self._provider_checks.forget(
                str((frame.get("params") or {}).get("provider_id"))
            )
            return self._after_provider_change(
                provider_ops.provider_remove(**(frame.get("params") or {}))
            )
        if method == "provider-set-enabled":
            from vicoa.rpc import provider_ops

            return self._after_provider_change(
                provider_ops.provider_set_enabled(**(frame.get("params") or {}))
            )
        if method == "refresh-agent-models":
            params = frame.get("params") or {}
            return {
                "agents": self._agent_models.refresh_many(
                    rpc_agents_param(params), force=params.get("force") is True
                )
            }
        if method == "provider-probe":
            params = dict(frame.get("params") or {})
            if params.pop("background", False):
                self._provider_checks.start(str(params.get("provider_id")))
                return {"started": True}
            return self._provider_checks.run(**params)
        if method == ASK_METHOD:
            return self._agent_questions.rpc(frame.get("params") or {})
        if method == "agent-status":
            return self.agent_status_rpc(frame.get("params") or {})
        if method == "agent-update":
            return self._agent_updates.start(
                str((frame.get("params") or {}).get("agent"))
            )
        if method and method.startswith("agent-sign-in"):
            return self._agent_sign_in_rpc(method, frame.get("params") or {})
        if method == "fetch-provider-usage":
            from vicoa.rpc import provider_usage

            return provider_usage.fetch_provider_usage(**(frame.get("params") or {}))
        if method == "fetch-claude-usage":
            # Pre-registry name; same code path (see rpc/provider_usage.py).
            from vicoa.rpc import provider_usage

            return provider_usage.fetch_claude_usage(**(frame.get("params") or {}))
        return {"error": f"unknown RPC method: {method}"}

    def _supported_rpc_methods(self) -> list[str]:
        """RPC methods this daemon serves — advertised on connect AND routed in
        `_handle_rpc_request`. Single source so the two never drift apart.
        """
        return [
            "spawn-session",
            TAKE_OVER_METHOD,
            "prewarm-session",
            "list-local-sessions",
            "list-local-projects",
            "read-local-session",
            "import-local-session",
            "list-files",
            "read-file",
            "read-file-range",
            "stat-file",
            "write-file",
            "scan-files",
            "scan-commands",
            "list-skills",
            "get-skill",
            "install-skill",
            "uninstall-skill",
            "plugin-catalog",
            "plugin-list",
            "plugin-install",
            "plugin-remove",
            "plugin-enable",
            "plugin-set-enabled",
            "plugin-trust-grant",
            "plugin-file",
            "plugin-data-read",
            "plugin-settings-get",
            "plugin-settings-set",
            "plugin-reload",
            "plugin-log",
            "plugin-logs-read",
            "plugin-link",
            "git-status",
            "git-identity",
            "git-diff",
            "git-log",
            "git-commit-files",
            "git-commit-diff",
            "git-show-file",
            "git-repos",
            "git-branches",
            "git-compare",
            "git-compare-diff",
            "git-stage",
            "git-unstage",
            "git-commit",
            "github-pr-list",
            "git-worktree-list",
            "git-worktree-check-name",
            "git-worktree-remove",
            "worktree-trust-grant",
            "worktree-run-setup",
            "worktree-setup-status",
            "list-open-apps",
            "open-path",
            "scan-agents",
            "agent-install",
            "agent-install-status",
            "provider-list",
            "provider-add",
            "provider-remove",
            "provider-set-enabled",
            "provider-probe",
            ASK_METHOD,
            "agent-status",
            "agent-update",
            "agent-sign-in",
            "agent-sign-in-status",
            "agent-sign-in-code",
            "agent-sign-in-cancel",
            "refresh-agent-models",
            "fetch-provider-usage",
            "fetch-claude-usage",
            *PTY_RPC_METHODS,
        ]

    def scan_agents_rpc(self) -> dict[str, Any]:
        """Re-probe for installed agent CLIs and publish the fresh result.

        Detection otherwise runs at registration (D3 — keeping `--version`
        subprocesses off the heartbeat loop) and after an install this daemon
        made itself, so an agent the user installed after the daemon started
        stays invisible. This is how to refresh it without a restart, which
        matters because a restart would kill the machine's live sessions.

        Not cheap: `find_npm_cli` falls back to an `npm config get prefix`
        subprocess per miss. Call it on an explicit user action, a finished
        install, or for a limited time while waiting for one.

        Returns the fresh map directly so the caller doesn't need a cloud
        round-trip; the push to `machines.machine_metadata` is what lets *other*
        clients (web, mobile) converge.
        """
        agents = self._detect_available_agents()
        self.push_available_agents(agents)
        self._agent_models.refresh_in_background(
            agent for agent, installed in agents.items() if installed
        )
        return {"available_agents": agents}

    def agent_status_rpc(self, params: dict[str, Any]) -> dict[str, Any]:
        """`agent-status` {agents}: version, update and last check of each.

        `agents` maps an id to `version`, `latest` (a newer release
        `agent-update` can install), `update` (`phase` running, done or failed,
        `output`, `error`) and `check` (`running`, or how the last
        `provider-probe` ended), `signed_in` for an agent `agent-sign-in` can
        sign in. A key without an answer is left out.
        """
        asked = params.get("agents")
        known = set(self._known_agent_ids())
        agents = [a for a in asked if a in known] if isinstance(asked, list) else []
        statuses = self._agent_updates.status_many(agents)
        for agent, status in statuses.items():
            check = self._provider_checks.status(agent)
            if check is not None:
                status["check"] = check
        for agent, signed_in in self._agent_sign_ins.signed_in_many(agents).items():
            statuses[agent]["signed_in"] = signed_in
        return {"agents": statuses}

    def _agent_sign_in_rpc(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        """`agent-sign-in` {agent, browser}: start it; `browser` when the user is
        at this machine. The others take the `id` it answers with:
        `agent-sign-in-status`, `agent-sign-in-code` {code} and
        `agent-sign-in-cancel`.
        """
        if method == "agent-sign-in":
            return self._agent_sign_ins.start(
                str(params.get("agent")), browser=params.get("browser") is True
            )
        sign_in_id = str(params.get("id"))
        if method == "agent-sign-in-code":
            return self._agent_sign_ins.submit_code(
                sign_in_id, str(params.get("code") or "")
            )
        if method == "agent-sign-in-cancel":
            return self._agent_sign_ins.cancel(sign_in_id)
        return self._agent_sign_ins.status(sign_in_id)

    def _agent_cli(self, agent: str) -> str | None:
        """The CLI to ask for ``agent``'s version.

        None for a provider from the user's config: `npx --version` is npm's
        version, not the agent's.
        """
        spec = effective_acp_agents().get(agent)
        if spec is None:
            return self._model_listing_binary(agent)
        if spec != GENERIC_ACP_AGENTS.get(agent):
            return None
        found = resolve_agent_binary(spec, which=_find_cli_in_common_locations)
        if found and not os.path.isabs(found):
            return _find_cli_in_common_locations(found)
        return found

    def _on_agent_updated(self, agent: str) -> None:
        self._forget_cli_lookups()
        self._agent_models.refresh_in_background([agent])

    def agent_install_rpc(self, params: dict[str, Any]) -> dict[str, Any]:
        """`agent-install` {agent}: download the pinned build in the background.

        Returns at once with where the install stands (`phase`, bytes); poll
        `agent-install-status` for the rest. An agent the machine already has
        (the user's own install, or Vicoa's copy on the pinned build) answers
        `installed` without downloading anything; Vicoa's copy on an older
        build is upgraded. Failures carry a stable `error_code`.
        """
        agent = params.get("agent")
        if not isinstance(agent, str) or agent not in MANAGED_AGENTS:
            return {
                "error": f"Vicoa can't install {agent!r} on this machine.",
                "error_code": "unknown_agent",
            }
        if (
            self._check_agent_installation(agent) is None
            and self._managed_upgrade_due(agent) is None
        ):
            # The machine row can predate this install (detection runs at
            # registration), which is how a client came to offer Install:
            # republish so it stops.
            Thread(
                target=self._publish_available_agents,
                name="publish-agents",
                daemon=True,
            ).start()
            return {
                "agent": agent,
                "phase": "installed",
                "path": self._resolved_cli(agent),
                "already_installed": True,
            }
        try:
            return self._agent_installer.start(agent).to_dict()
        except InstallError as exc:
            return {"agent": agent, "error": exc.message, "error_code": exc.code}

    def agent_install_status_rpc(self, params: dict[str, Any]) -> dict[str, Any]:
        """`agent-install-status` {agent?}: what can be installed here, and how
        the installs this daemon ran are going.

        `installable` maps each agent this machine can take a build of to its
        pinned `version` and download `size`, for the button's label, plus
        `managed_version` when Vicoa's copy is already here (older than
        `version` while an upgrade is due).
        """
        agent = params.get("agent")
        only = agent if isinstance(agent, str) and agent else None
        installable: dict[str, Any] = {}
        for name in MANAGED_AGENTS:
            if only is not None and name != only:
                continue
            offer = self._agent_installer.offer(name)
            if offer is not None:
                installable[name] = offer
        return {
            "installable": installable,
            "installs": self._agent_installer.status(only),
        }

    def _on_agent_installed(self, agent: str) -> None:
        """A managed install finished: publish it, so pickers update by themselves."""
        print(f"[daemon] installed {agent} for this machine")
        self._forget_cli_lookups()
        self._publish_available_agents()
        self._agent_models.refresh_in_background([agent])

    def _managed_upgrade_due(self, agent: str) -> str | None:
        """The older build of Vicoa's copy this machine runs ``agent`` on, if any.

        None when the user's own install is what runs (we never touch that) or
        Vicoa's copy is already the pinned build.
        """
        outdated = self._agent_installer.outdated_copy(agent)
        if outdated is None or self._resolved_cli(agent) != outdated.path:
            return None
        return outdated.version

    def _upgrade_managed_agents(self) -> None:
        """Bring Vicoa's copies up to the builds this release pins.

        Self-update is off for them, so this is the only way they move. Runs
        in the background at start; the older build keeps serving sessions
        until the new one is in place, and a failure (offline, say) is retried
        at the next start.
        """
        for agent in MANAGED_AGENTS:
            try:
                old = self._managed_upgrade_due(agent)
                if old is None:
                    continue
                if self._agent_installer.auto_upgrade_blocked(agent):
                    # The pinned build failed here before (didn't run, or
                    # didn't match its checksum): another full download at
                    # every start won't change that. Install still retries.
                    logger.info("not updating %s: its pinned build failed here", agent)
                    continue
                print(f"[daemon] updating {agent} {old} for this machine")
                self._agent_installer.start(agent)
            except InstallError as exc:
                logger.info("not updating %s: %s", agent, exc.message)
            except Exception:  # noqa: BLE001 - never let this stop the daemon
                logger.warning("updating %s failed", agent, exc_info=True)

    def _publish_available_agents(self) -> None:
        """Re-detect the agents and push them to the machine row."""
        try:
            self.push_available_agents(self._detect_available_agents())
        except Exception:  # noqa: BLE001 - best effort; the next scan corrects it
            logger.warning("publishing available agents failed", exc_info=True)

    def _note_agent_missing(self, agent: str) -> None:
        """A spawn found ``agent`` gone: republish if the pickers still offer it.

        The list is detected at registration, so a CLI removed since then keeps
        showing as installed until a Refresh. The spawn that runs into it fails
        either way; this makes it the only one. Once the row says not
        installed, further misses republish nothing. ``pop`` lets only one of
        two concurrent spawns start the publish.
        """
        if not self._published_agents.pop(agent, False):
            return
        Thread(
            target=self._publish_available_agents,
            name="publish-agents",
            daemon=True,
        ).start()

    def _resolved_cli(self, agent: str) -> str | None:
        """The CLI detection finds for ``agent`` (user install first, then managed).

        Remembered for a few seconds (see ``_cli_cache``).
        """
        now = time.monotonic()
        cached = self._cli_cache.get(agent)
        if cached is not None and now - cached[0] < _CLI_LOOKUP_TTL_SECONDS:
            return cached[1]
        generation = self._cli_cache_generation
        path = self._find_cli(agent)
        if generation == self._cli_cache_generation:
            self._cli_cache[agent] = (now, path)
        return path

    def _forget_cli_lookups(self) -> None:
        self._cli_cache_generation += 1
        self._cli_cache.clear()

    def _find_cli(self, agent: str) -> str | None:
        if agent == _CLAUDE_AS_FOUND:
            from integrations.cli_wrappers.claude_code.utils.cli_finder import (
                find_claude_cli,
            )

            try:
                return find_claude_cli()
            except FileNotFoundError:
                return None
        if agent == "claude":
            path = self._resolved_cli(_CLAUDE_AS_FOUND)
            if path is None:
                return None
            if _is_windows_batch(path) and not sdk_bundles_claude():
                # The SDK refuses to run npm's claude.cmd (cmd.exe re-parses
                # its arguments), and the frozen daemon has no bundled build to
                # fall back on. Vicoa's copy reads the same sign-in, so use it;
                # without one Claude can't run sessions here (see
                # _claude_is_npm_shim_only). With a bundled build the SDK picks
                # that itself, so the shim still counts as installed.
                return managed_cli_path("claude")
            return path
        if agent == "codex":
            return find_codex_cli()
        if agent == "opencode":
            return find_opencode_cli()
        return None

    def _claude_cli_args(self) -> list[str]:
        """`--claude-cli=<path>`: the Claude CLI detection found, when the SDK
        wouldn't find that one itself.

        The SDK searches on its own (its bundled build first, then PATH and a
        few dirs), but never under ~/.vicoa/agents, nor in most of the dirs
        detection probes (npm prefix, winget links...). So Vicoa's copy is
        always handed over, and so is the user's own whenever the SDK has no
        bundled build to prefer, as in the frozen daemon. With one, the user's
        install is left to the SDK, which picks its version-matched build.
        """
        path = self._resolved_cli("claude")
        if not path:
            return []
        if not is_managed_path(path) and sdk_bundles_claude():
            return []
        # Never npm's Windows shim: `_find_cli` only returns one when the SDK
        # has a bundled build, and that case returned just above.
        return _resolved_binary_args("--claude-cli", path)

    def _claude_is_npm_shim_only(self) -> bool:
        """Claude is installed, but only as npm's Windows shim Vicoa can't run."""
        path = self._resolved_cli(_CLAUDE_AS_FOUND)  # cached: no second search
        return path is not None and _is_windows_batch(path)

    def _after_provider_change(self, result: dict[str, Any]) -> dict[str, Any]:
        """Re-publish `available_agents` once the config file changed.

        The new (or removed) provider is spawnable the moment the file is
        written — `effective_acp_agents` is keyed on its mtime — but every
        client's picker reads the cloud machine row, so push the fresh map
        the same way the Rescan button does. Failed ops (`error` key) change
        nothing and skip the push.
        """
        if "error" not in result:
            result["available_agents"] = self.scan_agents_rpc()["available_agents"]
        return result

    def _cache_agent_models_from_probe(self, probe: dict[str, Any]) -> None:
        """Persist a successful probe's model/mode lists as the machine's
        `machine_agent_models` row, so the new-session picker can offer them
        before a session has ever run (plans/todos/agent-integration-followups.md
        §2b). The daemon cannot write that table itself; the agent-facing
        `PUT /machines/{id}/agent-models/{agent}` in the servers process does,
        with the same write-on-change upsert the session PATCH uses.

        Best-effort and silent: a cache miss only means the picker keeps its
        catalog placeholders, which is where it was before the probe.
        """
        if not probe.get("ok") or not self.machine_id:
            return
        agent_id = str(probe.get("id") or "").strip()
        models = probe.get("models") or []
        if not agent_id or not models:
            return
        payload: dict[str, Any] = {"models": models}
        modes = probe.get("modes") or []
        if modes:
            payload["modes"] = modes
        try:
            self._put(
                f"/api/v1/machines/{self.machine_id}/agent-models/{agent_id}",
                payload,
            ).raise_for_status()
        except Exception as exc:
            # Includes a 401: the probe itself succeeded, and a dead credential
            # is the heartbeat loop's to act on, not this side effect's.
            logger.debug(
                "[daemon] agent-models cache for %s not written: %s", agent_id, exc
            )

    def _model_listing_binary(self, agent: str) -> str | None:
        """The CLI a session of ``agent`` would run, for listing its models.

        The same binary on purpose: the list differs between versions, and the
        picker must offer what the session will accept. For Claude that is the
        SDK's bundled build whenever the spawn leaves the choice to the SDK
        (see `_claude_cli_args`).
        """
        if agent == "claude":
            path = self._resolved_cli("claude")
            if path and not is_managed_path(path) and sdk_bundles_claude():
                return sdk_bundled_claude_path() or path
            return path
        if agent in ("codex", "opencode"):
            return self._resolved_cli(agent)
        pi_spec = PI_FAMILY_AGENTS.get(agent)
        if pi_spec is not None:
            from integrations.headless.pi_family.spec import resolve_agent_binary

            found = resolve_agent_binary(pi_spec, which=_find_cli_in_common_locations)
            if found and not os.path.isabs(found):
                found = _find_cli_in_common_locations(found) or found
            return found
        if agent == antigravity_spec.CATALOG_ID:
            return antigravity_spec.resolve_agy_binary(
                which=_find_cli_in_common_locations
            )
        return None

    def _model_listing_env(self, agent: str, binary: str) -> dict[str, str]:
        """Environment for a model listing: the user's, minus Vicoa's own.

        A `VICOA_*` variable inherited from the shell that started the daemon
        could make the CLI's Vicoa hooks or plugins think this is a session.
        Claude also needs `USER`, which a launchd-started daemon may lack.
        """
        env = {k: v for k, v in os.environ.items() if not k.startswith("VICOA_")}
        if "USER" not in env:
            try:
                env["USER"] = getpass.getuser()
            except (KeyError, OSError):
                pass  # no user name to give; the CLI then works without one
        if agent in SELF_UPDATE_OFF:
            env.update(pinned_build_env(agent, binary))
        return env

    def _publish_agent_models(
        self, agent: str, choices: AgentChoices, probe: dict[str, Any]
    ) -> None:
        """Send a fresh listing to the machine's cached lists."""
        if not self.machine_id:
            return
        payload: dict[str, Any] = {"models": choices.models, "probe": probe}
        if choices.modes:
            payload["modes"] = choices.modes
        self._put(
            f"/api/v1/machines/{self.machine_id}/agent-models/{agent}", payload
        ).raise_for_status()

    def push_available_agents(self, agents: dict[str, bool]) -> None:
        """Refresh `available_agents` in the cloud machine row.

        Re-POSTs register, which is idempotent: the backend anchors on
        (user_id, hardware_id), so this updates the existing row in place —
        same machine_id, no dropped sessions, no WS reconnect — and its
        metadata merge replaces `available_agents` wholesale. It also
        broadcasts a `machine-update`, which is how other clients find out.

        Deliberately NOT `register_machine()`: that sends `cwd`, which the
        backend prepends to `recent_directories`, so reusing it would pollute
        the user's directory picker with the daemon's cwd on every scan.
        Heartbeat is not an option either — its metadata merge silently drops
        writes (missing `flag_modified`; see the plan doc).
        """
        if not self.machine_id:
            # Local-only daemon: no cloud row to refresh. The RPC's return
            # value is still correct.
            return
        try:
            response = self._post(
                "/api/v1/machines/register",
                {
                    "machine_id": self.machine_id,
                    "hardware_id": hardware_id_hash(),
                    "hostname": platform.node()[:255],
                    "platform": platform.platform()[:255],
                    "home_dir": str(Path.home()),
                    "metadata": {
                        "available_agents": agents,
                        "agent_labels": self._agent_labels(),
                        "capabilities": self._capabilities(),
                    },
                },
            )
            response.raise_for_status()
            self._published_agents = dict(agents)
        except Exception:
            # The caller already has the fresh map; failing to publish it is
            # not worth failing the scan over.
            logger.warning("failed to publish available_agents", exc_info=True)

    def _session_env(
        self, agent: str, session_id: str, auto_title: str | None = None
    ) -> dict[str, str]:
        """The environment a headless session child runs with."""
        env = os.environ.copy()
        # The `vicoa` the agent runs has to reach the server this session is on.
        env["VICOA_API_KEY"] = self.api_key
        env["VICOA_API_URL"] = self.base_url
        search_path = path_with_own_command(env.get("PATH"))
        if search_path is not None:
            env["PATH"] = search_path
        env.setdefault("VICOA_AGENT_TYPE", self._agent_display_name(agent))
        env["VICOA_AGENT_INSTANCE_ID"] = session_id
        # Recorded as instance_metadata['source'] when the agent registers.
        env["VICOA_SPAWN_SOURCE"] = "app"
        # VICOA_AGENT_TYPE and VICOA_SPAWN_SOURCE also tell the @vicoa/opencode
        # plugin, which OpenCode loads into the `opencode acp` our runner
        # starts, that this session is already ours: it stays off instead of
        # registering the same instance (early, for a prewarm) and ending it on
        # exit. Keep both set for every session, prewarmed or not.
        # Hand the agent the title that named its worktree; never pass on
        # one this daemon itself inherited.
        env.pop(SESSION_TITLE_ENV, None)
        if auto_title:
            env[SESSION_TITLE_ENV] = auto_title
        # A copy Vicoa installed stays on the build it pinned: left alone, the
        # CLI would update itself in place to a version this release never ran.
        if agent in SELF_UPDATE_OFF:
            env.update(pinned_build_env(agent, self._resolved_cli(agent)))
        return env

    def _standby_key_for(
        self, directory: str, agent: str, metadata: dict[str, Any] | None
    ) -> str:
        """Pool key: the command this spawn would run, minus prompt and id."""
        settings = {k: v for k, v in (metadata or {}).items() if k != "prompt"}
        command = self._build_headless_command(
            directory=directory,
            agent=agent,
            session_id=PLACEHOLDER_SESSION_ID,
            metadata=settings or None,
        )
        return standby_key(command, PLACEHOLDER_SESSION_ID, directory)

    def _adopt_standby(
        self, directory: str, agent: str, metadata: dict[str, Any] | None
    ) -> tuple[str, subprocess.Popen[bytes]] | None:
        """Take the standby prewarmed for this spawn and give it the prompt.

        None when there is none (or it died), and the spawn starts cold.
        """
        if not supports_engine_standby(agent):
            return None
        entry = self._prewarm.take(self._standby_key_for(directory, agent, metadata))
        if entry is None:
            return None
        if not standby_is_ready(entry.session_id):
            # Its engine is still coming up. Waiting would hold the spawn (and
            # a bring-up that then fails ends in a timeout, not the reason a
            # cold start reports in the session), so start cold instead.
            self._prewarm.discard(entry, "not_ready")
            return None
        clear_standby_ready(entry.session_id)
        clear_session_registered(entry.session_id)
        if not send_go(entry.process, self._extract_prompt(metadata)):
            self._prewarm.discard(entry, "gone")
            return None
        print(f"[daemon] adopted prewarmed {agent} session {entry.session_id}")
        return entry.session_id, entry.process

    def _forget_standby(self, entry: Standby, reason: str) -> None:
        """A discarded standby never registered; drop its stderr capture.

        Kept when the standby exited on its own: that is a crash at start-up,
        and its stderr is the only record of why.
        """
        clear_standby_ready(entry.session_id)
        if reason == "exited":
            return
        try:
            self._session_stderr_path(entry.session_id).unlink(missing_ok=True)
        except OSError:
            pass  # still open on Windows; harmless

    # ------------------------------------------------------------------
    # Sessions started outside Vicoa (issue #235)
    # ------------------------------------------------------------------
    def _import_client(self) -> Any:
        from vicoa.sdk.client import VicoaClient

        return VicoaClient(api_key=self.api_key, base_url=self.base_url)

    def list_local_sessions_rpc(self, params: dict[str, Any]) -> dict[str, Any]:
        """Handle `list-local-sessions`: this machine's native agent sessions.

        Newest first, one page at a time, each marked with the Vicoa session it
        already is (`vicoa_instance_id`), if any. See `vicoa.local_sessions`.

        With `project_id`, every session that would join that project and isn't
        in Vicoa yet, unpaged; with `all_projects`, the same for every project,
        each session naming its own. The other params don't apply.
        """
        from vicoa import local_sessions

        raw_project = params.get("project_id")
        project_id = raw_project if isinstance(raw_project, str) else None
        if project_id or params.get("all_projects") is True:
            return self._with_import_client(
                "Couldn't list the sessions",
                lambda client, machine_id: local_sessions.list_pending_sessions(
                    client, machine_id, project_id or None
                ),
            )
        agent = params.get("agent")
        directory = params.get("directory")
        try:
            result = local_sessions.list_local_sessions(
                agent=agent if isinstance(agent, str) and agent else None,
                directory=directory
                if isinstance(directory, str) and directory
                else None,
                limit=int(params.get("limit") or local_sessions.DEFAULT_LIMIT),
                offset=int(params.get("offset") or 0),
                include_scripted=bool(params.get("include_scripted")),
            )
        except (TypeError, ValueError) as exc:
            return {"error": f"Invalid parameters: {exc}"}
        except local_sessions.LocalSessionError as exc:
            return {"error": str(exc)}
        if self.machine_id and result["sessions"]:
            client = self._import_client()
            try:
                local_sessions.mark_linked(client, self.machine_id, result["sessions"])
            finally:
                client.close()
        return result

    def _with_import_client(
        self, failure: str, work: Callable[[Any, str], dict[str, Any]]
    ) -> dict[str, Any]:
        from vicoa.local_sessions import LocalSessionError
        from vicoa.sdk.exceptions import APIError, VicoaError

        if not self.machine_id:
            return {"error": "This machine isn't registered with Vicoa yet"}
        client = self._import_client()
        try:
            return work(client, self.machine_id)
        except LocalSessionError as exc:
            return {"error": str(exc)}
        except APIError as exc:
            return {"error": f"{failure}: {exc.detail}"}
        except VicoaError as exc:
            return {"error": f"{failure}: {exc}"}
        finally:
            client.close()

    def list_local_projects_rpc(self, params: dict[str, Any]) -> dict[str, Any]:
        """Handle `list-local-projects`: the projects this machine's sessions
        that aren't in Vicoa yet belong to, the most recently used first. Each
        names the newest `limit` sessions of each agent, to pass to
        `import-local-session` together with its `project_dir`."""
        from vicoa import local_sessions

        raw_limit = params.get("limit")
        limit = (
            raw_limit
            if isinstance(raw_limit, int) and raw_limit > 0
            else local_sessions.DEFAULT_SESSIONS_PER_PROJECT
        )
        return self._with_import_client(
            "Couldn't list the projects",
            lambda client, machine_id: local_sessions.list_local_projects(
                client, machine_id, limit=limit
            ),
        )

    def read_local_session_rpc(self, params: dict[str, Any]) -> dict[str, Any]:
        """Handle `read-local-session`: one page of a native session's messages,
        to show it before it is imported. Nothing is stored on the server.
        `before` is the `index` of the oldest message already shown; without it
        the answer also names the Vicoa session this one already is, if any."""
        from vicoa import local_sessions

        agent = params.get("agent")
        native_id = params.get("native_id")
        before = params.get("before")
        if not isinstance(agent, str) or not isinstance(native_id, str):
            return {"error": "agent and native_id are required"}
        try:
            page = local_sessions.read_local_session(
                agent, native_id, before=before if isinstance(before, int) else None
            )
        except local_sessions.LocalSessionError as exc:
            return {"error": str(exc)}
        if self.machine_id and before is None:
            client = self._import_client()
            try:
                local_sessions.mark_linked(client, self.machine_id, [page["session"]])
            finally:
                client.close()
            page["vicoa_instance_id"] = page["session"]["vicoa_instance_id"]
        return page

    def import_local_session_rpc(self, params: dict[str, Any]) -> dict[str, Any]:
        """Handle `import-local-session`: turn one native session into a Vicoa
        session with its history. Idempotent: importing it again returns the
        session it already became (`created: false`)."""
        from vicoa import local_sessions

        agent = params.get("agent")
        project_dir = params.get("project_dir")
        native_id = params.get("native_id")
        if not isinstance(native_id, str) or not native_id.strip():
            return {"error": "native_id is required"}
        result = self._with_import_client(
            "Couldn't import the session",
            lambda client, machine_id: local_sessions.import_local_session(
                client,
                machine_id=machine_id,
                native_id=native_id.strip(),
                agent=agent if isinstance(agent, str) and agent else None,
                project_dir=project_dir
                if isinstance(project_dir, str) and project_dir
                else None,
            ),
        )
        if "error" in result:
            return result
        print(
            f"[daemon] imported {result.get('agent')} session {native_id} as "
            f"{result.get('agent_instance_id')} ({result.get('message_count')} messages)"
        )
        return result

    def prewarm_session_rpc(self, frame: dict[str, Any]) -> dict[str, Any]:
        """Handle `prewarm-session`: start the session a spawn would start, early.

        Same params as `spawn-session` minus the prompt. The session is launched
        with ``--standby`` (see vicoa.standby): its engine comes up now, and it
        registers only when a matching `spawn-session` hands it the prompt. The
        server never hears of an unused one.

        Returns `{"status": "started" | "warm"}`, `{"skipped": <reason>}` when
        this request is not one to prewarm, or `{"error": ...}`.
        """
        params = frame.get("params") or {}
        try:
            directory = params.get("directory")
            if not isinstance(directory, str) or not directory.strip():
                raise ValueError("Invalid directory supplied")
            agent = self._normalize_agent(str(params.get("agent") or "claude"))
            metadata_raw = params.get("metadata")
            metadata = (
                {k: v for k, v in metadata_raw.items() if k != "prompt"}
                if isinstance(metadata_raw, dict)
                else None
            )
            self._validate_session_metadata(agent, metadata)
        except ValueError as exc:
            return {"error": str(exc)}

        worktree_param = params.get("worktree")
        if prewarm_disabled():
            return {"skipped": "disabled"}
        if not supports_engine_standby(agent):
            return {"skipped": "agent"}
        if params.get("resume"):
            return {"skipped": "resume"}
        if isinstance(worktree_param, dict) and worktree_param.get("new") is True:
            # Named from the prompt before launch, so it cannot start early.
            return {"skipped": "worktree"}
        if self._fatal_auth.is_set():
            return {"skipped": "auth"}
        expanded_directory = os.path.expanduser(directory.strip())
        # A saved agent's own folder is made for its first chat.
        if in_agent_home(expanded_directory):
            os.makedirs(expanded_directory, exist_ok=True)
        if not os.path.isdir(expanded_directory):
            return {"skipped": "directory"}
        title = params.get("title")
        session_title = title.strip() if isinstance(title, str) else None

        key = self._standby_key_for(expanded_directory, agent, metadata)
        if self._prewarm.refresh(key) is not None:
            return {"status": "warm"}
        available = available_memory_bytes()
        if available is not None and available < PREWARM_MIN_AVAILABLE_BYTES:
            return {"skipped": "memory"}
        if self._check_agent_installation(agent):
            return {"skipped": "not_installed"}

        def launch() -> tuple[str, subprocess.Popen[bytes]]:
            session_id = str(uuid4())
            command = self._build_headless_command(
                directory=expanded_directory,
                agent=agent,
                session_id=session_id,
                metadata=metadata,
            )
            command.append("--standby")
            process = self._launch_session_process(
                command,
                cwd=expanded_directory,
                env=self._session_env(agent, session_id, session_title),
                session_id=session_id,
                stdin_pipe=True,
            )
            return session_id, process

        try:
            self._prewarm.add(key, launch)
        except Exception as exc:  # noqa: BLE001 - a failed prewarm is just a cold spawn
            return {"error": f"Failed to prewarm: {exc}"}
        print(f"[daemon] prewarming {agent} session at {expanded_directory}")
        return {"status": "started"}

    def spawn_session_rpc(self, frame: dict[str, Any]) -> dict[str, Any]:
        """Handle a `spawn-session` RPC: launch a headless agent, return its id.

        Phase 5 (websocket-migration §2.8): no machine_spawn_requests row is
        created — the AgentInstance the agent self-registers is the only record.
        The agent reads VICOA_SPAWN_SOURCE to record its launch source.

        Returns `{"agent_instance_id": ...}` on success, `{"error": ...}` on
        failure; the daemon WS client wraps either in an `rpc-response`.
        """
        params = frame.get("params") or {}
        # The naming budget for an auto-named worktree counts from here.
        received_at = time.monotonic()
        # Set before the try so the except-path rollback can see it even if an
        # early validation step raises.
        worktree_info: dict[str, Any] | None = None
        # The session title that came with an auto-named worktree, if any.
        auto_title: str | None = None
        try:
            directory = params.get("directory")
            if not isinstance(directory, str) or not directory.strip():
                raise ValueError("Invalid directory supplied")
            normalized_agent = self._normalize_agent(
                str(params.get("agent") or "claude")
            )
            metadata_raw = params.get("metadata")
            metadata = metadata_raw if isinstance(metadata_raw, dict) else None
            # Validate before any filesystem / install side effects so a bad
            # mode produces a clean RPC error, not a half-prepared directory.
            self._validate_session_metadata(normalized_agent, metadata)

            # Resuming reuses the existing instance id instead of minting a new
            # one, so the relaunched agent reattaches to the same row (and, for
            # Claude, to the transcript already filed under that id).
            # `resume.agent_session_id` is the agent's own conversation handle,
            # recorded by the previous run — a separate thing from the instance
            # id, and absent when the agent can't restore its history.
            #
            # Parsed and guarded here, alongside the other validation, so a
            # refused resume leaves no half-prepared worktree or directory
            # behind.
            resume = params.get("resume")
            resume_instance_id: str | None = None
            resume_agent_session_id: str | None = None
            if isinstance(resume, dict):
                raw_instance = resume.get("agent_instance_id")
                if isinstance(raw_instance, str) and raw_instance.strip():
                    resume_instance_id = raw_instance.strip()
                raw_agent_session = resume.get("agent_session_id")
                if isinstance(raw_agent_session, str) and raw_agent_session.strip():
                    resume_agent_session_id = raw_agent_session.strip()
                if resume_instance_id is None:
                    raise ValueError("resume requires agent_instance_id")

                # Archiving a session doesn't kill its agent (the archive
                # signal now stops the wrapper, but a resume can still race it,
                # or hit a --no-daemon session that never got the signal). The
                # agent is still there and usable, so don't spawn a second one
                # — that would attach two wrappers to the same instance and
                # every user message would get answered twice. Instead reopen
                # the row and hand the caller back the running session.
                if self._session_process_is_running(resume_instance_id):
                    logger.info(
                        "resume: session %s already has a running agent; "
                        "reopening instead of spawning a duplicate",
                        resume_instance_id,
                    )
                    self._update_instance_status(resume_instance_id, "AWAITING_INPUT")
                    return {
                        "agent_instance_id": resume_instance_id,
                        "already_running": True,
                    }

            expanded_directory = os.path.expanduser(directory.strip())
            worktree_param = _new_worktree_param(params)
            if worktree_param is not None:
                worktree_info = self._create_spawn_worktree(directory, worktree_param)
                # The server is naming this worktree from the prompt; take the
                # name if it lands in time (the user's own pick always wins).
                auto_name_token = worktree_param.get(AUTO_NAME_PARAM)
                requested_name = worktree_param.get("name")
                user_named = isinstance(requested_name, str) and bool(
                    requested_name.strip()
                )
                if (
                    isinstance(auto_name_token, str)
                    and auto_name_token
                    and not user_named
                ):
                    worktree_info, auto_title = self._apply_auto_name(
                        worktree_info,
                        auto_name_token,
                        deadline=received_at + AUTO_NAME_BUDGET_SECONDS,
                    )
                expanded_directory = _directory_in_worktree(directory, worktree_info)
            try:
                os.makedirs(expanded_directory, exist_ok=True)
            except OSError as exc:
                raise _SpawnRefused(
                    SpawnFailure(
                        "directory_failed",
                        f"Failed to launch headless session: {exc}",
                        os_error=_os_error_number(exc),
                    )
                ) from exc

            install_error = self._check_agent_installation(normalized_agent)
            if install_error:
                self._note_agent_missing(normalized_agent)
                raise _SpawnRefused(SpawnFailure("not_installed", install_error))

            # `title`: a title the spawn brings for its session (a task
            # session is titled after its task), handed to the registration so
            # nothing has to generate one. It beats a title that came with the
            # worktree name; a resume keeps the session's own. Old servers
            # never send it.
            spawn_title = params.get("title")
            if (
                resume_instance_id is None
                and isinstance(spawn_title, str)
                and spawn_title.strip()
            ):
                auto_title = spawn_title.strip()

            # A session prewarmed for exactly this spawn (same directory, agent
            # and settings) is already running its engine: hand it the prompt
            # instead of launching a cold one. Never for a resume or a new
            # worktree, which are not prewarmed.
            adopted = (
                self._adopt_standby(expanded_directory, normalized_agent, metadata)
                if resume_instance_id is None and worktree_info is None
                else None
            )
            if adopted is not None:
                session_id, process = adopted
            else:
                session_id = resume_instance_id or str(uuid4())
                env = self._session_env(normalized_agent, session_id, auto_title)
                command = self._build_headless_command(
                    directory=expanded_directory,
                    agent=normalized_agent,
                    session_id=session_id,
                    metadata=metadata,
                    is_resuming=resume_instance_id is not None,
                    agent_session_id=resume_agent_session_id,
                )
                self._spawn_time_heartbeat()
                # A resume reuses the id; make sure no stale marker from a
                # previous run can satisfy the wait below.
                clear_session_registered(session_id)
                process = self._launch_session_process(
                    command, cwd=expanded_directory, env=env, session_id=session_id
                )
        except Exception as exc:  # noqa: BLE001 - any spawn failure -> rpc result
            self._rollback_worktree(worktree_info)
            return _spawn_failure_from(exc).to_rpc()

        # Monitor with request_id="" — there is no spawn-request row, so the
        # monitor's status reports are no-ops, but the crash-fallback that sets
        # a terminal AgentInstance status still runs.
        Thread(
            target=self._monitor_session_process,
            kwargs={
                "request_id": "",
                "session_id": session_id,
                "process": process,
            },
            daemon=True,
        ).start()
        # Hold the RPC until the agent's instance row exists. Returning at
        # Popen time told the caller "spawned" for a process that might still
        # fail to register — it then navigated to a row that never appeared,
        # with the real reason buried in a log file. This is the same shape
        # the SSE spawn path already has (`_wait_for_process_ready` +
        # "started"); the RPC path never got it.
        failure = self._wait_for_registration(session_id, process)
        if failure is not None:
            self._rollback_worktree(worktree_info)
            print(
                f"[daemon] RPC spawn-session {normalized_agent} failed: "
                f"{failure.message}"
            )
            return failure.to_rpc()
        print(f"[daemon] RPC spawn-session launched {normalized_agent}: {session_id}")
        result: dict[str, Any] = {"agent_instance_id": session_id}
        if adopted is not None:
            result["prewarmed"] = True
        # The repo's main checkout for whatever the agent's cwd is — a
        # subfolder, a linked worktree — so the server files the *project's*
        # folder (not the worktree, not the subfolder) as the recent directory.
        # Best-effort and absent for a plain folder; the wrapper reports the
        # same thing at registration.
        repo_root = (
            get_project_path(str(worktree_info["repo_root"]))
            if worktree_info is not None
            else get_git_identity(expanded_directory)[0]
        )
        if repo_root:
            result["repo_root"] = repo_root
        if worktree_info is not None:
            # Returned only for immediate display; the agent self-registers with
            # project=worktree path, which stays the source of truth.
            result["worktree_path"] = worktree_info["path"]
            result["branch"] = worktree_info["branch"]
            result.update(self._set_up_spawn_worktree(worktree_info))
        return result

    def take_over_session_rpc(self, params: dict[str, Any]) -> dict[str, Any]:
        """Launch another agent for a session (``protocol/agent_switch.py``).

        Returns once it has taken the session over, or with why it couldn't. The
        agent the session has keeps running until then, so a failed start leaves
        the session's status alone.
        """
        try:
            resume = params.get("resume")
            resume = resume if isinstance(resume, dict) else {}
            session_id = resume.get("agent_instance_id")
            token = resume.get("take_over")
            directory = params.get("directory")
            if not (
                isinstance(session_id, str)
                and session_id
                and isinstance(token, str)
                and token
                and isinstance(directory, str)
                and directory.strip()
            ):
                raise ValueError("Invalid take-over request")
            agent = self._normalize_agent(str(params.get("agent") or ""))
            raw_metadata = params.get("metadata")
            metadata = raw_metadata if isinstance(raw_metadata, dict) else None
            self._validate_session_metadata(agent, metadata)
            cwd = os.path.expanduser(directory.strip())
            if not os.path.isdir(cwd):
                raise ValueError(f"{directory} is no longer there.")
            install_error = self._check_agent_installation(agent)
            if install_error:
                self._note_agent_missing(agent)
                raise _SpawnRefused(SpawnFailure("not_installed", install_error))

            agent_session_id = resume.get("agent_session_id")
            command = self._build_headless_command(
                directory=cwd,
                agent=agent,
                session_id=session_id,
                metadata=metadata,
                is_resuming=True,
                agent_session_id=(
                    agent_session_id if isinstance(agent_session_id, str) else None
                ),
            )
            env = self._session_env(agent, session_id)
            env[TAKE_OVER_TOKEN_ENV] = token
            clear_session_registered(session_id)
            process = self._launch_session_process(
                command, cwd=cwd, env=env, session_id=session_id
            )
        except Exception as exc:  # noqa: BLE001 - any failure is the RPC's result
            return _spawn_failure_from(exc).to_rpc()

        failure = self._wait_for_registration(
            session_id, process, timeout=TAKE_OVER_WAIT_SECONDS
        )
        if failure is not None:
            return failure.to_rpc()
        Thread(
            target=self._monitor_session_process,
            kwargs={"request_id": "", "session_id": session_id, "process": process},
            daemon=True,
        ).start()
        return {"agent_instance_id": session_id}

    def _create_spawn_worktree(
        self, directory: str, worktree_param: dict[str, Any]
    ) -> dict[str, Any]:
        """The fresh branch and checkout a spawn asked for, off the HEAD of
        ``directory``'s repository.

        The path is computed here, never supplied; an optional ``name`` is the
        user's pick for the branch, else a random slug.
        """
        from vicoa.rpc.worktree_ops import create_worktree

        requested_name = worktree_param.get("name")
        created = create_worktree(
            directory,
            name=requested_name if isinstance(requested_name, str) else None,
            # A preferred name (a task's), not the user's pick: take `name-2`, …
            # when it is taken. Old servers never send it.
            suffix_if_taken=worktree_param.get("suffix_if_taken") is True,
        )
        if "error" in created:
            raise _SpawnRefused(
                SpawnFailure(
                    "worktree_failed", f"Failed to create worktree: {created['error']}"
                )
            )
        return created

    def _set_up_spawn_worktree(self, worktree_info: dict[str, Any]) -> dict[str, Any]:
        """Run a new worktree's setup commands (committed `vicoa.json` in the
        source repo working tree); return what the spawn's result says of them.

        The daemon is the executor — it runs the commands here, in the
        background, so every spawn path gets them: web, mobile, the CLI, an
        automation fired by the scheduler with no client attached. The client
        only observes, over `worktree-setup-status`.

        Contract: `setup_commands` in the result ⇔ the daemon did NOT run them.
        A trusted repo runs here and the field is omitted; an untrusted one
        keeps today's `setup_commands` + `setup_trusted: false` + `setup_env` so
        the client can confirm, grant trust and ask for the run (an old web
        types them into its terminal instead). That invariant is what keeps
        every client/daemon version pairing to exactly one run. Best-effort:
        never fail a launched spawn.
        """
        result: dict[str, Any] = {}
        try:
            from vicoa.rpc.worktree_setup import (
                read_committed_config,
                worktree_env_vars,
            )

            source_repo = str(worktree_info["repo_root"])
            worktree_path = str(worktree_info["path"])
            config = read_committed_config(source_repo)
            setup_commands = config.setup
            if not setup_commands:
                return result
            started = self._start_worktree_setup(
                worktree_path, source_repo, commands=setup_commands
            )
            if started.get("error") == "untrusted":
                result["setup_commands"] = setup_commands
                # The confirm shows teardown too: approving the repo lets it run
                # unattended when the worktree is removed. The client hands both
                # lists back with the grant.
                result["teardown_commands"] = config.teardown
                result["setup_trusted"] = False
                result["setup_env"] = worktree_env_vars(
                    worktree_path=worktree_path,
                    source_repo=source_repo,
                    branch_name=str(worktree_info["branch"]),
                )
                status = "untrusted"
            elif "error" in started:
                status = "failed"
            else:
                status = "running"
            result["worktree_setup"] = {
                "status": status,
                "total": len(setup_commands),
                "worktree_path": worktree_path,
            }
        except Exception as exc:  # noqa: BLE001 - setup resolve is best-effort
            print(f"[daemon] worktree setup resolve failed: {exc}")
        return result

    def _grant_worktree_trust(self, params: dict[str, Any]) -> dict[str, Any]:
        """`worktree-trust-grant`: the user approved a repo's worktree commands.

        `setup_commands` / `teardown_commands` are the lists the confirm showed;
        the grant covers those, so a repo edited after the confirm asks again.
        A client that sends neither (an older one) trusts what the repo holds
        now. `directory` is the SOURCE repo the commands came from.
        """
        from protocol.worktree_config import normalize_lifecycle_commands
        from vicoa.rpc.worktree_trust import grant_repo_trust

        repo_dir = params.get("directory")
        if not isinstance(repo_dir, str) or not repo_dir.strip():
            return {"error": "worktree-trust-grant requires a directory"}
        shown: dict[str, list[str] | None] = {}
        for hook in ("setup", "teardown"):
            value = params.get(f"{hook}_commands")
            if value is None:
                shown[hook] = None
            elif isinstance(value, list) and all(isinstance(c, str) for c in value):
                shown[hook] = normalize_lifecycle_commands(value)
            else:
                return {
                    "error": f"worktree-trust-grant: {hook}_commands must be a "
                    "list of strings"
                }
        grant_repo_trust(
            repo_dir,
            setup_commands=shown["setup"],
            teardown_commands=shown["teardown"],
        )
        return {"ok": True}

    def _start_worktree_setup(
        self,
        worktree_path: str,
        source_repo: str,
        *,
        commands: list[str] | None = None,
    ) -> dict[str, Any]:
        """Kick off a worktree's setup in a background thread; return at once.

        The single entry point for both spawn and the `worktree-run-setup` RPC.
        Trust-gated on the source repo (`{"error": "untrusted"}` when the user
        hasn't approved its vicoa.json's commands, as they are now, on this
        machine; `commands` the caller read that aren't those count the same).
        It runs the commands the trust check saw. One run per worktree at
        a time — a second request while one is in flight answers
        `already_running` instead of racing two installs. Progress goes to a
        `SetupRunRecorder` (read back over `worktree-setup-status`) and, as
        before, to the daemon log.
        """
        from vicoa.rpc.worktree_setup import (
            HookResult,
            SetupEvent,
            SetupRunRecorder,
            run_worktree_setup,
        )
        from vicoa.rpc.worktree_trust import trusted_commands

        trusted = trusted_commands(source_repo)
        if trusted is None:
            return {"error": "untrusted"}
        if commands is not None and commands != trusted.setup:
            return {"error": "untrusted"}
        commands = trusted.setup
        if not commands:
            return {"ok": True, "started": False, "total": 0}

        key = os.path.realpath(os.path.expanduser(worktree_path))
        with self._worktree_setup_lock:
            if key in self._worktree_setup_running:
                return {"ok": True, "started": False, "already_running": True}
            self._worktree_setup_running.add(key)

        try:
            recorder = SetupRunRecorder(
                worktree_path=worktree_path,
                source_repo=source_repo,
                commands=commands,
            )
        except Exception as exc:  # noqa: BLE001 - recording must not block the run
            print(f"[daemon] worktree setup recorder unavailable: {exc}")
            recorder = None

        def _log(event: SetupEvent) -> None:
            if recorder is not None:
                recorder(event)
            if event.type == "output" and event.chunk:
                print(f"[worktree-setup] {event.chunk}", end="")
            elif event.type == "command_completed":
                print(f"[worktree-setup] $ {event.command} -> exit {event.exit_code}")

        def _run() -> None:
            try:
                result: HookResult = run_worktree_setup(
                    worktree_path, source_repo, commands=commands, on_event=_log
                )
                if recorder is not None:
                    recorder.finish(result)
                if result.results and not result.ok:
                    print(f"[daemon] worktree setup reported failures: {worktree_path}")
            except Exception as exc:  # noqa: BLE001 - background setup is best-effort
                if recorder is not None:
                    recorder.fail(str(exc))
                print(f"[daemon] worktree background setup failed: {exc}")
            finally:
                with self._worktree_setup_lock:
                    self._worktree_setup_running.discard(key)

        Thread(target=_run, daemon=True, name="worktree-setup").start()
        return {"ok": True, "started": True, "total": len(commands)}

    def _run_worktree_setup_background(self, params: dict[str, Any]) -> dict[str, Any]:
        """`worktree-run-setup`: a client asks for a worktree's setup to run now.

        Used after the user confirms an untrusted repo's vicoa.json (the client
        grants trust, then calls this), and by old-daemon-era Windows clients.
        Trust-gated on the source repo. Returns at once; see
        `_start_worktree_setup` for the run itself.
        """
        worktree_path = params.get("worktree_path")
        directory = params.get("directory")
        if not isinstance(worktree_path, str) or not worktree_path.strip():
            return {"error": "worktree-run-setup requires a worktree_path"}
        if not isinstance(directory, str) or not directory.strip():
            return {"error": "worktree-run-setup requires a directory"}
        return self._start_worktree_setup(worktree_path, directory)

    def _sweep_worktree_trash(self) -> None:
        """Finish deleting worktrees a previous daemon trashed but never reclaimed
        (see `worktree_ops._remove_via_trash`). Background threads; a failure
        here is logged and must never keep the daemon from starting."""
        try:
            from vicoa.rpc.worktree_ops import sweep_trash

            count = sweep_trash()
            if count:
                print(f"[daemon] reclaiming {count} trashed worktree folder(s)")
        except Exception as exc:  # noqa: BLE001 - housekeeping is best-effort
            print(f"[daemon] worktree trash sweep failed: {exc}")

    def _run_worktree_teardown_best_effort(self, params: dict[str, Any]) -> None:
        """Run a worktree's teardown commands before removal; swallow failures.

        Only the app-driven `git-worktree-remove` reaches here. Output goes to the
        daemon log (teardown is background, not shown in the session terminal like
        setup is). Any error is logged and dropped so the removal always proceeds.
        """
        worktree_path = params.get("worktree_path")
        repo_dir = params.get("cwd")
        if not isinstance(worktree_path, str) or not isinstance(repo_dir, str):
            return
        # Teardown runs unattended, so there is no confirm to show here — it only
        # fires when the repo is already trusted (the user approved its commands,
        # teardown included, and they haven't changed since) and the teardown in
        # the worktree being removed is the approved one. Anything else is
        # skipped, same as an untrusted repo's setup.
        try:
            from vicoa.rpc.worktree_setup import (
                SetupEvent,
                read_committed_config_commands,
                run_worktree_teardown,
            )
            from vicoa.rpc.worktree_trust import is_teardown_trusted

            teardown = read_committed_config_commands(worktree_path, "teardown")
            if not teardown:
                return
            if not is_teardown_trusted(repo_dir, teardown):
                print(
                    "[daemon] worktree teardown skipped: its commands aren't "
                    f"trusted on this machine: {worktree_path}"
                )
                return

            def _log(event: SetupEvent) -> None:
                if event.type == "output" and event.chunk:
                    print(f"[worktree-teardown] {event.chunk}", end="")
                elif event.type == "command_completed":
                    print(
                        f"[worktree-teardown] $ {event.command} "
                        f"-> exit {event.exit_code}"
                    )

            result = run_worktree_teardown(
                worktree_path, repo_dir, commands=teardown, on_event=_log
            )
            if result.results and not result.ok:
                print(f"[daemon] worktree teardown reported failures: {worktree_path}")
        except Exception as exc:  # noqa: BLE001 - teardown is best-effort
            print(f"[daemon] worktree teardown failed: {exc}")

    def _apply_auto_name(
        self, created: dict[str, Any], token: str, *, deadline: float
    ) -> tuple[dict[str, Any], str | None]:
        """Rename a just-created worktree to the server's suggestion, if it
        arrives by `deadline` (`time.monotonic()`; `protocol.worktree_naming`).

        Returns the worktree info, renamed or not, and the session title to
        hand the agent. On a late answer or a failed rename the random name
        stays; it is never renamed after the agent starts.
        """
        from vicoa.rpc.worktree_ops import rename_new_worktree

        names = self._auto_names.wait(token, max(0.0, deadline - time.monotonic()))
        if names is None:
            logger.info(
                "worktree name did not arrive in time; keeping %s", created["branch"]
            )
            return created, None
        if names.branch:
            renamed = rename_new_worktree(created, names.branch)
            if "error" in renamed:
                logger.warning(
                    "could not rename worktree %s to %s: %s",
                    created["branch"],
                    names.branch,
                    renamed["error"],
                )
            else:
                created = renamed
        return created, names.title

    def _rollback_worktree(self, worktree_info: dict[str, Any] | None) -> None:
        """Remove a worktree created for a spawn that then failed to launch.

        Best-effort: a rollback failure must not mask the original spawn error.
        """
        if not worktree_info:
            return
        try:
            from vicoa.rpc.worktree_ops import remove_worktree

            remove_worktree(
                str(worktree_info["repo_root"]), worktree_info["path"], force=True
            )
        except Exception as exc:  # noqa: BLE001 - rollback is best-effort
            print(f"[daemon] worktree rollback failed: {exc}")

    def process_request(self, request: dict[str, Any]) -> None:
        request_id_raw = request.get("request_id")
        if not request_id_raw:
            print("[daemon] spawn request missing request_id; skipping")
            return

        request_id = str(request_id_raw)

        with self._active_request_ids_lock:
            if request_id in self._active_request_ids:
                print(
                    f"[daemon] skipping duplicate request {request_id} (already in progress)"
                )
                return
            self._active_request_ids.add(request_id)

        # _handed_off becomes True when the monitor thread takes ownership of the
        # request_id. The finally block releases it on every failure path so the
        # request can be retried; the monitor thread releases it on completion.
        _handed_off = False
        worktree_info: dict[str, Any] | None = None
        try:
            directory = request.get("directory")
            agent = str(request.get("agent", "claude"))
            try:
                normalized_agent = self._normalize_agent(agent)
            except ValueError as exc:
                self.report_request_status(
                    request_id,
                    "error",
                    message=f"Invalid agent '{agent}': {exc}",
                )
                return
            metadata_raw = request.get("metadata")
            metadata = metadata_raw if isinstance(metadata_raw, dict) else None
            try:
                self._validate_session_metadata(normalized_agent, metadata)
            except ValueError as exc:
                self.report_request_status(
                    request_id,
                    "error",
                    message=str(exc),
                )
                return

            if not isinstance(directory, str) or not directory.strip():
                self.report_request_status(
                    request_id,
                    "error",
                    message="Invalid directory supplied",
                )
                return

            expanded_directory = os.path.expanduser(directory.strip())
            worktree_param = _new_worktree_param(metadata)
            if worktree_param is not None:
                try:
                    worktree_info = self._create_spawn_worktree(
                        directory, worktree_param
                    )
                except _SpawnRefused as exc:
                    self.report_request_status(
                        request_id, "error", message=exc.failure.message
                    )
                    return
                expanded_directory = _directory_in_worktree(directory, worktree_info)
            try:
                os.makedirs(expanded_directory, exist_ok=True)
            except Exception as exc:
                self.report_request_status(
                    request_id,
                    "error",
                    message=f"Unable to prepare directory: {exc}",
                )
                return

            agent_install_error = self._check_agent_installation(normalized_agent)
            if agent_install_error:
                self._note_agent_missing(normalized_agent)
                self.report_request_status(
                    request_id,
                    "error",
                    message=agent_install_error,
                )
                return

            session_id = str(request.get("agent_instance_id") or uuid4())
            env = self._session_env(normalized_agent, session_id)

            command = self._build_headless_command(
                directory=expanded_directory,
                agent=normalized_agent,
                session_id=session_id,
                metadata=metadata,
            )

            print(
                f"[daemon] launching {normalized_agent} session (request={request_id}) at {expanded_directory}"
            )

            # Show the machine as active, without waiting on the server.
            self._spawn_time_heartbeat()

            try:
                process = self._launch_session_process(
                    command, cwd=expanded_directory, env=env, session_id=session_id
                )
            except Exception as exc:
                self.report_request_status(
                    request_id,
                    "error",
                    message=f"Failed to launch headless session: {exc}",
                )
                return

            if not self._wait_for_process_ready(process):
                exit_code = process.poll()
                self.report_request_status(
                    request_id,
                    "error",
                    message=(
                        "Headless session failed to start"
                        if exit_code is None
                        else "Headless process exited with code "
                        f"{_describe_exit_code(exit_code)}"
                    ),
                )
                return

            started = self.report_request_status(
                request_id,
                "started",
                agent_instance_id=session_id,
                message="Session started",
                retry_on_missing_agent=True,
                retry_timeout=30.0,
            )

            if not started:
                print(
                    f"[daemon] failed to mark request {request_id} as started; terminating session"
                )
                try:
                    process.terminate()
                    process.wait(timeout=5)
                except Exception:
                    try:
                        process.kill()
                    except Exception:
                        pass
                self.report_request_status(
                    request_id,
                    "error",
                    message="Failed to start headless session",
                )
                return

            # Launch monitor thread so we can continue polling
            session_thread = Thread(
                target=self._monitor_session_process,
                kwargs={
                    "request_id": request_id,
                    "session_id": session_id,
                    "process": process,
                },
                daemon=True,
            )
            session_thread.start()
            print(
                f"[daemon] session {session_id} running in background, continuing to poll for requests"
            )
            _handed_off = True
            if worktree_info is not None:
                self._set_up_spawn_worktree(worktree_info)
        finally:
            if not _handed_off:
                self._rollback_worktree(worktree_info)
                self._active_request_ids.discard(request_id)

    def _wait_for_registration(
        self,
        session_id: str,
        process: subprocess.Popen[Any],
        *,
        timeout: float = REGISTRATION_WAIT_SECONDS,
        interval: float = 0.1,
    ) -> SpawnFailure | None:
        """Block until the child's registered marker appears.

        Returns None once the row exists, else the failure for the RPC result:
        `exited_early` (its message is the reason the child reported on stderr,
        if it left one), `server_unavailable` (the child gave up because the
        server never accepted its registration) or `registration_timeout`. A
        child that is still alive at the deadline is terminated — a runner that
        has not registered inside its own budget is either wedged or about to
        give up, and letting it run on would recreate the invisible zombie this
        wait exists to prevent.
        """
        marker = registered_marker_path(session_id)
        deadline = time.time() + timeout
        while True:
            if marker.exists():
                clear_session_registered(session_id)
                return None
            code = process.poll()
            if code is not None:
                # The child died before registering. Its report line is
                # usually the actionable reason (not logged in, bad model, a
                # missing dependency) — surface it verbatim, since "try again"
                # would not help. The exception is a registration the server
                # never accepted: there, trying again is the advice. Only when
                # there is nothing to show do we fall back to the generic,
                # retry-friendly message.
                tail = self._read_session_stderr_tail(
                    session_id, max_bytes=_PRE_REGISTRATION_STDERR_BYTES
                )
                unavailable, reason = _reason_before_registration(tail)
                if unavailable:
                    # The retry warnings and the last error stay in the log.
                    logger.warning(
                        "[daemon] session %s gave up registering; stderr tail:\n%s",
                        session_id,
                        tail,
                    )
                    return SpawnFailure(
                        "server_unavailable",
                        "Couldn't start the session. The Vicoa server at "
                        f"{self.base_url} isn't available right now, please try "
                        "again.",
                        exit_code=code,
                    )
                reason = reason[:300]
                if reason:
                    message = f"Couldn't start the session: {reason}"
                elif code >= _WINDOWS_STATUS_MIN:
                    # Windows killed it before it ran a line, so there is no
                    # stderr to show and a retry rarely helps; the status code
                    # is the only clue, so don't hide it behind "try again".
                    message = (
                        "Couldn't start the session: the agent exited with "
                        f"{_describe_exit_code(code)}"
                    )
                else:
                    message = (
                        "Couldn't start the session. The agent exited "
                        "unexpectedly, please try again."
                    )
                return SpawnFailure("exited_early", message, exit_code=code)
            if time.time() >= deadline:
                if marker.exists():
                    clear_session_registered(session_id)
                    return None
                try:
                    process.terminate()
                except Exception:  # noqa: BLE001, S110 - best effort
                    pass
                # Timed out waiting for the agent to come online — almost always
                # a transient slow/unreachable server, so retry is the right
                # advice. The stderr tail here is just the runner's last log
                # line (rarely actionable) and would clutter the message, so it
                # goes to the daemon log, not to the user.
                tail = self._read_session_stderr_tail(session_id)
                if tail:
                    logger.warning(
                        "[daemon] session %s registration timed out after %.0fs; "
                        "stderr tail:\n%s",
                        session_id,
                        timeout,
                        tail,
                    )
                return SpawnFailure(
                    "registration_timeout",
                    "Couldn't start the session. It didn't come online in "
                    "time, please try again.",
                )
            time.sleep(interval)

    def _wait_for_process_ready(
        self,
        process: subprocess.Popen[Any],
        *,
        timeout: float = 5.0,
        interval: float = 0.1,
    ) -> bool:
        deadline = time.time() + timeout
        while time.time() < deadline:
            if process.poll() is not None:
                return False
            time.sleep(interval)
        return True

    # ------------------------------------------------------------------
    # Main loop
    # ------------------------------------------------------------------
    def run(self) -> None:
        self._sweep_worktree_trash()
        try:
            # Before anything launches, so no session of ours can be on a
            # build it removes.
            self._agent_installer.tidy()
        except Exception:  # noqa: BLE001 - housekeeping; retried next start
            logger.warning("tidying managed agents failed", exc_info=True)
        try:
            if not self._register_for_run():
                return
            self._agent_models.refresh_in_background(
                agent
                for agent, installed in self._published_agents.items()
                if installed
            )
            Thread(
                target=self._upgrade_managed_agents,
                name="agent-upgrade",
                daemon=True,
            ).start()
            # Renew the credential in the background now that registration has
            # proven the session works. daemon=True so it never blocks exit;
            # the finally below wakes it out of its long sleep.
            Thread(target=self._renewal_loop, name="key-renewal", daemon=True).start()
            self.send_heartbeat()
            self._catchup_poll()
            self._listen_for_spawn_requests()
        except AuthenticationError:
            # A 401 on a main-thread REST call (startup register/heartbeat, or
            # the SSE GET). Background heartbeat-thread 401s instead set
            # _fatal_auth and stop the stream, surfacing via the check below.
            self._fatal_auth.set()
        except MachineLimitReached as exc:
            # The plan is full. Nothing to retry and nothing to re-auth: wind
            # down cleanly with the same message the spawned-daemon path gives,
            # rather than a stack trace or a lone sentence with nowhere to go.
            print(machine_limit_message(exc.detail, exc.upgrade_url))
            self._machine_limit.set()
        except KeyboardInterrupt:
            print("[daemon] shutting down")
            return
        finally:
            self._stop_renewal.set()
            # Unused standbys would exit on their own once the daemon's pipes
            # close; say so explicitly rather than rely on process teardown.
            self._prewarm.close()

        if self._fatal_auth.is_set():
            self._handle_fatal_auth()
        elif self._machine_limit.is_set():
            self._handle_machine_limit()

    def _listen_for_spawn_requests(self) -> None:
        """Dispatch to the WebSocket listener when configured, else SSE."""
        if self.ws_url:
            self._ws_listen_for_spawn_requests()
        else:
            self._sse_listen_for_spawn_requests()

    def _ws_listen_for_spawn_requests(self) -> None:
        """Receive spawn requests over /ws (websocket-migration §4 Phase 2).

        A `spawn-request` frame is a wake-up only — the request is still
        claimed atomically over REST via `_catchup_poll`, exactly as on SSE.
        The WS client owns its own full-jitter reconnect loop (§2.10), so the
        REST heartbeat just runs alongside it on a background thread.
        """
        stop_heartbeat = Event()

        client = SpawnRequestWsClient(
            ws_url=str(self.ws_url),
            api_key=self.api_key,
            machine_id=str(self.machine_id),
            cli_version=self.cli_version,
            on_spawn_request=self._catchup_poll,
            on_connect=self._catchup_poll,
            on_rpc_request=self._handle_rpc_request,
            on_worktree_name=self._auto_names.deliver,
            rpc_methods=self._supported_rpc_methods(),
            # Skill install/uninstall mutate the on-disk skills dir; route them
            # through the single ordered worker so two writes can't interleave.
            ordered_rpc_methods=sorted(
                PTY_ORDERED_METHODS | {"install-skill", "uninstall-skill"}
            ),
        )
        # Publish the client so ``request_stop()`` (desktop shutdown, another
        # thread) can interrupt the blocking reconnect loop; if the stop
        # request already landed while register/heartbeat/catchup were still
        # running, honour it before entering the loop.
        self._ws_client = client
        if self._stop_requested.is_set():
            client.stop()

        def _heartbeat_loop() -> None:
            while not stop_heartbeat.wait(1):
                if self._heartbeat_due():
                    try:
                        self.send_heartbeat()
                    except AuthenticationError:
                        # The WS client owns its own reconnect loop, so a dead
                        # credential never surfaces there — the heartbeat is the
                        # authoritative stopper. _fatal_auth is already set;
                        # stop the client so client.run() returns and run()
                        # flags + exits.
                        client.stop()
                        return

        hb_thread = Thread(target=_heartbeat_loop, daemon=True)
        hb_thread.start()

        try:
            client.run()
        finally:
            self._ws_client = None
            stop_heartbeat.set()
            client.stop()
            self._shutdown_terminals()

    def _sse_listen_for_spawn_requests(self) -> None:
        _BACKOFF = [0, 1, 2, 4, 8, 8, 8]
        attempt = 0
        # Stop reconnecting once a 401 marks the credential dead — the broad
        # ``except`` below would otherwise treat the AuthenticationError as a
        # transient drop and back off forever. ``run()`` then flags + exits.
        while not self._fatal_auth.is_set():
            try:
                self._sse_connect_and_process()
                attempt = 0
            except KeyboardInterrupt:
                raise
            except Exception as exc:
                logger.warning(f"Connection lost: {exc}")
                self._catchup_poll()
                delay = _BACKOFF[min(attempt, len(_BACKOFF) - 1)]
                attempt += 1
                if delay:
                    time.sleep(delay)

    def _sse_connect_and_process(self) -> None:
        import sseclient

        stop_heartbeat = False

        def _heartbeat_loop() -> None:
            while not stop_heartbeat:
                time.sleep(1)
                if stop_heartbeat:
                    break
                if self._heartbeat_due():
                    self.send_heartbeat()

        hb_thread = Thread(target=_heartbeat_loop, daemon=True)
        hb_thread.start()

        try:
            url = f"{self.base_url}/api/v1/machines/{self.machine_id}/spawn-requests/stream"
            # 35s read timeout: server heartbeat is every 15s, so 2 missed heartbeats
            # raises requests.Timeout — the outer reconnect loop then fires immediately
            # rather than letting the connection silently hang on a dead socket.
            with self.session.get(url, stream=True, timeout=(10, 35)) as response:
                self._raise_for_auth(response)
                response.raise_for_status()
                client = sseclient.SSEClient(response)
                for event in client.events():
                    if event.event == "spawn_request":
                        # Treat SSE as a wake-up signal only. Claim via the
                        # /next poll endpoint so the request is atomically
                        # marked "claimed" in the DB before we process it.
                        # This prevents _catchup_poll from re-delivering the
                        # same request while process_request is still running.
                        # Submit to self._spawn_executor so the SSE consumer
                        # loop is never blocked by process_request's worst-case
                        # 35 s runtime (_wait_for_process_ready + retry loop).
                        claimed = self.poll_for_requests()
                        if claimed is None:
                            print("[daemon] no pending requests found in DB")
                        while claimed:
                            self._spawn_executor.submit(self.process_request, claimed)
                            claimed = self.poll_for_requests()
        finally:
            stop_heartbeat = True

    def _catchup_poll(self) -> None:
        """Claim any requests that arrived while SSE was disconnected."""
        request = self.poll_for_requests()
        if request is None:
            return
        while request:
            print(
                f"[daemon] catchup: found pending request {request.get('request_id')}"
            )
            self._spawn_executor.submit(self.process_request, request)
            request = self.poll_for_requests()


def run_daemon(
    *,
    api_key: str,
    base_url: str,
    poll_interval: int = DEFAULT_POLL_INTERVAL_SECONDS,
    heartbeat_interval: int = DEFAULT_HEARTBEAT_INTERVAL_SECONDS,
    cli_version: str | None = None,
    ws_url: str | None = None,
    connected_notice: str | None = None,
) -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        datefmt="%H:%M:%S",
    )
    daemon = MachineDaemon(
        api_key=api_key,
        base_url=base_url,
        poll_interval=poll_interval,
        heartbeat_interval=heartbeat_interval,
        cli_version=cli_version,
        # The `/ws` endpoint shares host:port with the agent-facing REST API
        # (websocket-migration §2.1), so derive it from base_url by default —
        # one URL covers production (agents.vicoa.ai) and local dev
        # (localhost:8080). `VICOA_WS_URL` overrides when host differs.
        ws_url=ws_url or os.getenv("VICOA_WS_URL") or derive_ws_url(base_url),
    )
    daemon.connected_notice = connected_notice
    daemon.run()
