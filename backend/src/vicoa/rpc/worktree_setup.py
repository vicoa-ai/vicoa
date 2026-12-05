"""Execution engine for worktree lifecycle commands (setup / teardown).

Runs on the machine that owns the worktree, inside a background daemon thread
(the daemon is threaded, not asyncio — this module is deliberately sync). Given a
normalized command list (see :mod:`protocol.worktree_config`) it runs each
command in the worktree, streaming output to an ``on_event`` callback so the
caller can surface progress, and stops at the first failure.

Ported from Paseo's ``runWorktreeSetupCommands`` with the gaps it documents
closed: a per-command wall-clock timeout and a cooperative abort (session stop /
worktree removal), both enforced with a process-group tree-kill so a hung
``npm ci`` can't wedge the worktree forever.

Cross-platform: commands run under a plain ``bash -c`` on POSIX and PowerShell
on Windows, with the daemon's own environment. That environment is where the
user's PATH (nvm/pyenv/homebrew/pnpm, which is what makes ``npm ci`` "just
work") comes from: the desktop app resolves it from the login shell when it
spawns the daemon, and a terminal-started daemon inherits it. Keep this module
free of POSIX-only top-level imports; Vicoa ships a Windows daemon.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Literal

if TYPE_CHECKING:
    from protocol.worktree_config import WorktreeConfig

# Per-command wall-clock ceiling and a whole-hook budget. Generous defaults —
# `npm ci` on a cold cache is slow — but bounded so a hang can't run forever.
DEFAULT_COMMAND_TIMEOUT_S = 600.0  # 10 min
DEFAULT_TOTAL_TIMEOUT_S = 1800.0  # 30 min

# Cap captured output per command so a chatty build can't balloon memory or the
# message it ends up in. Head + tail are kept; the middle is dropped.
_MAX_OUTPUT_BYTES = 64 * 1024
_TRUNCATION_MARKER = "\n...<output truncated>...\n"

_READ_CHUNK = 4096

# CSI / OSC escape sequences — stripped so streamed output is plain text.
_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")

HookName = Literal["setup", "teardown"]
EventType = Literal["command_started", "output", "command_completed"]


def strip_ansi(text: str) -> str:
    return _ANSI_RE.sub("", text)


@dataclass
class SetupEvent:
    """One progress signal for a lifecycle command, handed to ``on_event``.

    ``command_started`` and ``command_completed`` bracket each command;
    ``output`` carries a decoded, ANSI-stripped stdout/stderr chunk in between.
    """

    type: EventType
    hook: HookName
    index: int  # 1-based position in the command list
    total: int
    command: str
    cwd: str
    stream: Literal["stdout", "stderr"] | None = None  # output only
    chunk: str | None = None  # output only
    exit_code: int | None = None  # command_completed only
    duration_ms: int | None = None  # command_completed only
    timed_out: bool = False  # command_completed only
    aborted: bool = False  # command_completed only


@dataclass
class CommandResult:
    """Outcome of one lifecycle command."""

    command: str
    cwd: str
    exit_code: int | None
    duration_ms: int
    output: str  # combined stdout+stderr, ANSI-stripped, truncated
    timed_out: bool = False
    aborted: bool = False

    @property
    def ok(self) -> bool:
        return self.exit_code == 0 and not self.timed_out and not self.aborted


@dataclass
class HookResult:
    """Aggregate outcome of a whole setup / teardown run."""

    hook: HookName
    results: list[CommandResult] = field(default_factory=list)
    aborted: bool = False

    @property
    def ok(self) -> bool:
        # An empty command list is a vacuous success.
        return all(r.ok for r in self.results) and not self.aborted

    @property
    def failed_result(self) -> CommandResult | None:
        return next((r for r in self.results if not r.ok), None)


class _BoundedOutput:
    """Accumulates decoded output, keeping head + tail within a byte budget."""

    def __init__(self, max_bytes: int = _MAX_OUTPUT_BYTES) -> None:
        self._max = max_bytes
        self._head = bytearray()
        self._tail = bytearray()
        self._truncated = False

    def append(self, chunk: str) -> None:
        data = chunk.encode("utf-8", errors="replace")
        if not self._truncated and len(self._head) + len(data) <= self._max:
            self._head.extend(data)
            return
        self._truncated = True
        self._tail.extend(data)
        # Keep only the last half-budget of tail so it stays bounded.
        keep = self._max // 2
        if len(self._tail) > keep:
            del self._tail[: len(self._tail) - keep]

    def render(self) -> str:
        head = self._head.decode("utf-8", errors="replace")
        if not self._truncated:
            return head
        tail = self._tail.decode("utf-8", errors="replace")
        return f"{head}{_TRUNCATION_MARKER}{tail}"


def _shell_invocation(command: str) -> list[str]:
    """Build the argv that runs ``command`` under a stable script shell.

    POSIX: a non-login bash, so the environment is exactly the one the caller
    built. A login bash would not help a zsh user (it never reads ``.zshrc`` /
    ``.zprofile``) and would hurt everyone on macOS: ``/etc/profile`` runs
    ``path_helper``, which moves the system dirs to the front of PATH, so
    ``python3`` resolved to ``/usr/bin/python3`` instead of the user's.
    Windows: PowerShell with profile/execution-policy neutralized, so project
    commands run the same regardless of the machine's shell config.
    """
    if os.name == "nt":
        return [
            "powershell",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            command,
        ]
    return ["bash", "-c", command]


def worktree_env_vars(
    *,
    worktree_path: str,
    source_repo: str,
    branch_name: str,
    project_id: str | None = None,
) -> dict[str, str]:
    """The ``VICOA_*`` variables a worktree hook's environment carries.

    Single source of truth for the hook env contract, shared by the engine
    (which runs hooks in a subprocess with these set) and the untrusted-repo
    spawn result (an old web types setup into a terminal itself and exports the
    *same* vars first — otherwise ``$VICOA_BRANCH_NAME`` & co. are empty there).
    """
    env: dict[str, str] = {
        # Absolute, ~-expanded, slash-normalised paths. The web exports these
        # verbatim into the terminal, so a literal `~` (never expanded inside
        # quotes) or a trailing slash would break `cp "$VICOA_ROOT_PATH/..."`.
        "VICOA_WORKTREE_PATH": os.path.normpath(os.path.expanduser(worktree_path)),
        "VICOA_ROOT_PATH": os.path.normpath(os.path.expanduser(source_repo)),
        "VICOA_BRANCH_NAME": branch_name,
    }
    if project_id:
        env["VICOA_PROJECT_ID"] = project_id
    return env


def _build_env(
    *,
    worktree_path: str,
    source_repo: str,
    branch_name: str,
    project_id: str | None,
) -> dict[str, str]:
    env = os.environ.copy()
    # BASH_ENV would let a startup file rewrite the environment behind our back;
    # drop it so the shell the command runs in is predictable (matches Paseo).
    env.pop("BASH_ENV", None)
    env.update(
        worktree_env_vars(
            worktree_path=worktree_path,
            source_repo=source_repo,
            branch_name=branch_name,
            project_id=project_id,
        )
    )
    return env


def _popen_kwargs() -> dict[str, Any]:
    """Put the child in its own process group so the whole tree can be killed."""
    if os.name == "nt":
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        return {"creationflags": flags} if flags else {}
    return {"start_new_session": True}


def _terminate_tree(proc: subprocess.Popen[Any]) -> None:
    """Best-effort kill of the process and everything it spawned."""
    if proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            capture_output=True,
            check=False,
        )
        return
    # POSIX: signal the whole process group (created via start_new_session).
    import signal  # local: keep POSIX-only symbols out of module import on Windows

    try:
        pgid = os.getpgid(proc.pid)
    except ProcessLookupError:
        return
    try:
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return
    # Give it a moment to exit gracefully, then SIGKILL the stragglers.
    try:
        proc.wait(timeout=1.0)
        return
    except subprocess.TimeoutExpired:
        pass
    try:
        os.killpg(pgid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def _pump(stream: Any, on_chunk: Callable[[str], None]) -> None:
    """Drain a child pipe to ``on_chunk`` until EOF (runs in its own thread)."""
    try:
        while True:
            data = stream.read(_READ_CHUNK)
            if not data:
                break
            on_chunk(data.decode("utf-8", errors="replace"))
    except (ValueError, OSError):
        # Pipe closed underneath us during a kill — nothing left to read.
        return


def _run_one(
    command: str,
    *,
    hook: HookName,
    index: int,
    total: int,
    cwd: str,
    env: dict[str, str],
    command_timeout_s: float,
    deadline: float,
    abort: threading.Event | None,
    on_event: Callable[[SetupEvent], None] | None,
) -> CommandResult:
    started = time.monotonic()
    output = _BoundedOutput()
    lock = threading.Lock()

    def emit(event: SetupEvent) -> None:
        if on_event is not None:
            on_event(event)

    emit(
        SetupEvent(
            type="command_started",
            hook=hook,
            index=index,
            total=total,
            command=command,
            cwd=cwd,
        )
    )

    def on_chunk(stream: Literal["stdout", "stderr"], raw: str) -> None:
        text = strip_ansi(raw)
        if not text:
            return
        with lock:
            output.append(text)
        emit(
            SetupEvent(
                type="output",
                hook=hook,
                index=index,
                total=total,
                command=command,
                cwd=cwd,
                stream=stream,
                chunk=text,
            )
        )

    try:
        proc = subprocess.Popen(
            _shell_invocation(command),
            cwd=cwd,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            **_popen_kwargs(),
        )
    except OSError as exc:
        # e.g. bash/powershell not found — surface as a failed command, not a raise.
        duration_ms = int((time.monotonic() - started) * 1000)
        result = CommandResult(
            command=command,
            cwd=cwd,
            exit_code=None,
            duration_ms=duration_ms,
            output=f"failed to launch shell: {exc}",
        )
        emit(
            SetupEvent(
                type="command_completed",
                hook=hook,
                index=index,
                total=total,
                command=command,
                cwd=cwd,
                exit_code=None,
                duration_ms=duration_ms,
            )
        )
        return result

    readers = [
        threading.Thread(
            target=_pump,
            args=(proc.stdout, lambda c: on_chunk("stdout", c)),
            daemon=True,
        ),
        threading.Thread(
            target=_pump,
            args=(proc.stderr, lambda c: on_chunk("stderr", c)),
            daemon=True,
        ),
    ]
    for t in readers:
        t.start()

    cmd_deadline = min(started + command_timeout_s, deadline)
    timed_out = False
    aborted = False
    while True:
        if proc.poll() is not None:
            break
        now = time.monotonic()
        if abort is not None and abort.is_set():
            aborted = True
            _terminate_tree(proc)
            break
        if now >= cmd_deadline:
            timed_out = True
            _terminate_tree(proc)
            break
        # Short sleep keeps abort/timeout responsive without busy-spinning.
        time.sleep(0.05)

    exit_code = proc.wait()
    for t in readers:
        t.join(timeout=1.0)

    duration_ms = int((time.monotonic() - started) * 1000)
    result = CommandResult(
        command=command,
        cwd=cwd,
        exit_code=exit_code,
        duration_ms=duration_ms,
        output=output.render(),
        timed_out=timed_out,
        aborted=aborted,
    )
    emit(
        SetupEvent(
            type="command_completed",
            hook=hook,
            index=index,
            total=total,
            command=command,
            cwd=cwd,
            exit_code=exit_code,
            duration_ms=duration_ms,
            timed_out=timed_out,
            aborted=aborted,
        )
    )
    return result


def run_commands(
    commands: list[str],
    *,
    hook: HookName,
    worktree_path: str,
    source_repo: str,
    branch_name: str,
    project_id: str | None = None,
    on_event: Callable[[SetupEvent], None] | None = None,
    abort: threading.Event | None = None,
    command_timeout_s: float = DEFAULT_COMMAND_TIMEOUT_S,
    total_timeout_s: float = DEFAULT_TOTAL_TIMEOUT_S,
) -> HookResult:
    """Run a lifecycle hook's commands sequentially in the worktree.

    Stops at the first command that fails (non-zero exit, timeout, or abort) —
    later commands assume earlier ones succeeded. Returns a :class:`HookResult`;
    the caller decides what a failure means (setup leaves the worktree for
    inspection; teardown is non-fatal). Never raises for a command failure.
    """
    hook_result = HookResult(hook=hook)
    if not commands:
        return hook_result

    env = _build_env(
        worktree_path=worktree_path,
        source_repo=source_repo,
        branch_name=branch_name,
        project_id=project_id,
    )
    start = time.monotonic()
    deadline = start + total_timeout_s
    total = len(commands)

    for i, command in enumerate(commands, start=1):
        if abort is not None and abort.is_set():
            hook_result.aborted = True
            break
        result = _run_one(
            command,
            hook=hook,
            index=i,
            total=total,
            cwd=worktree_path,
            env=env,
            command_timeout_s=command_timeout_s,
            deadline=deadline,
            abort=abort,
            on_event=on_event,
        )
        hook_result.results.append(result)
        if result.aborted:
            hook_result.aborted = True
        if not result.ok:
            break

    return hook_result


def read_committed_config(source_repo: str) -> WorktreeConfig:
    """Read the committed worktree config from the repo: both hooks, from one file.

    Looks for ``.vicoa/config.json`` first, then a root ``vicoa.json`` (see
    ``COMMITTED_CONFIG_FILES``) — the first that exists AND parses to a non-empty
    config wins, so a stray empty file never shadows the other. Read from the
    working tree (not committed HEAD) so users can iterate without committing. Any
    read/parse error yields an empty config — a broken file must never break a
    spawn. Import kept local so the daemon's hot import path stays lean.
    """
    from protocol.worktree_config import (
        COMMITTED_CONFIG_FILES,
        WorktreeConfig,
        parse_committed_config,
    )

    root = Path(os.path.expanduser(source_repo)).resolve()
    for rel in COMMITTED_CONFIG_FILES:
        try:
            with open(root / rel, encoding="utf-8") as fh:
                data = json.load(fh)
        except (OSError, ValueError):
            continue
        parsed = parse_committed_config(data)
        if not parsed.is_empty():
            return parsed
    return WorktreeConfig()


def read_committed_config_commands(source_repo: str, hook: HookName) -> list[str]:
    """One hook's commands from the repo's committed worktree config
    (:func:`read_committed_config`)."""
    config = read_committed_config(source_repo)
    return config.setup if hook == "setup" else config.teardown


def current_branch(path: str) -> str:
    """Best-effort branch of the repo at ``path`` (``""`` when detached/broken)."""
    try:
        proc = subprocess.run(
            ["git", "-C", path, "rev-parse", "--abbrev-ref", "HEAD"],
            capture_output=True,
            check=False,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    if proc.returncode != 0:
        return ""
    branch = proc.stdout.decode("utf-8", errors="replace").strip()
    return "" if branch == "HEAD" else branch


def run_worktree_setup(
    worktree_path: str,
    source_repo: str,
    *,
    commands: list[str] | None = None,
    project_id: str | None = None,
    on_event: Callable[[SetupEvent], None] | None = None,
    abort: threading.Event | None = None,
) -> HookResult:
    """Run a worktree's setup commands in the worktree (blocking).

    The daemon is the executor: reads ``setup`` from the source repo working
    tree and runs it in ``worktree_path``. Callers stream ``on_event`` into a
    :class:`SetupRunRecorder` so any client (web, mobile, an automation with no
    client at all) can read progress back over ``worktree-setup-status``.
    ``commands`` is the list the caller checked trust against, so the run is
    exactly what was approved even if the file changes meanwhile; ``None``
    reads it here.
    """
    if commands is None:
        commands = read_committed_config_commands(source_repo, "setup")
    if not commands:
        return HookResult(hook="setup")
    return run_commands(
        commands,
        hook="setup",
        worktree_path=worktree_path,
        source_repo=source_repo,
        branch_name=current_branch(worktree_path),
        project_id=project_id,
        on_event=on_event,
        abort=abort,
    )


def run_worktree_teardown(
    worktree_path: str,
    repo_dir: str,
    *,
    commands: list[str] | None = None,
    project_id: str | None = None,
    on_event: Callable[[SetupEvent], None] | None = None,
    abort: threading.Event | None = None,
) -> HookResult:
    """Run a worktree's teardown commands before it is removed (blocking).

    Reads ``teardown`` from the worktree's own ``vicoa.json`` — it is about to be
    deleted, so its working tree is the authoritative copy. Non-fatal by
    contract: the caller runs this best-effort and proceeds with the removal
    regardless of the outcome. Branch is best-effort, only for the injected env.
    ``commands``, as for setup, is the list the caller checked trust against.
    """
    if commands is None:
        commands = read_committed_config_commands(worktree_path, "teardown")
    if not commands:
        return HookResult(hook="teardown")
    return run_commands(
        commands,
        hook="teardown",
        worktree_path=worktree_path,
        source_repo=repo_dir,
        branch_name=current_branch(worktree_path),
        project_id=project_id,
        on_event=on_event,
        abort=abort,
    )


# ── Run records ───────────────────────────────────────────────────────────────
#
# The daemon runs setup in a background thread with no terminal attached, so the
# only way a client learns what happened is to ask. One record per worktree,
# on disk (not just in memory): a session opened later — or after a daemon
# restart — can still show "setup failed at step 3" instead of nothing.

RunStatus = Literal["running", "succeeded", "failed"]
StepStatus = Literal["pending", "running", "ok", "failed"]

# How much of the log a status read hands back by default. Enough for a client
# to show the failing command's tail; the full log stays on disk.
DEFAULT_TAIL_BYTES = 16 * 1024


def setup_records_root() -> Path:
    """Where run records live; resolved at call time so a redirected HOME (tests) holds."""
    return Path.home() / ".vicoa" / "worktree_setup"


def _record_dir(worktree_path: str) -> Path:
    # Keyed by the resolved worktree path — the same worktree reached through a
    # symlink or a trailing slash must land on the same record.
    canonical = str(Path(os.path.expanduser(worktree_path)).resolve())
    digest = hashlib.sha1(canonical.encode("utf-8")).hexdigest()[:16]
    return setup_records_root() / digest


def _find_record_dir(path: str) -> Path | None:
    """The record dir for ``path`` or the nearest ancestor that has one."""
    current = Path(os.path.expanduser(path)).resolve()
    for candidate in (current, *current.parents):
        record_dir = _record_dir(str(candidate))
        if (record_dir / "status.json").is_file():
            return record_dir
    return None


def _atomic_write_json(path: Path, data: dict[str, Any]) -> None:
    """Write via tmp + rename so a concurrent status read never sees a torn file."""
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)


class SetupRunRecorder:
    """Persists one setup run's progress as ``status.json`` + ``output.log``.

    Feed it :class:`SetupEvent`s (it is a valid ``on_event``) and call
    :meth:`finish` with the :class:`HookResult`. Thread-safe for the single
    producer the engine is; readers go through :func:`read_setup_status`.
    """

    def __init__(
        self,
        *,
        worktree_path: str,
        source_repo: str,
        commands: list[str],
    ) -> None:
        self.dir = _record_dir(worktree_path)
        self.status_path = self.dir / "status.json"
        self.log_path = self.dir / "output.log"
        self._lock = threading.Lock()
        self._state: dict[str, Any] = {
            "status": "running",
            "worktree_path": os.path.normpath(os.path.expanduser(worktree_path)),
            "source_repo": os.path.normpath(os.path.expanduser(source_repo)),
            "started_at": time.time(),
            "finished_at": None,
            "total": len(commands),
            "commands": [
                {
                    "index": i,
                    "command": cmd,
                    "status": "pending",
                    "exit_code": None,
                    "duration_ms": None,
                    "timed_out": False,
                    "aborted": False,
                }
                for i, cmd in enumerate(commands, start=1)
            ],
        }
        self.dir.mkdir(parents=True, exist_ok=True)
        # A fresh run replaces the previous run's log for this worktree.
        self.log_path.write_text("", encoding="utf-8")
        self._flush()

    def _flush(self) -> None:
        try:
            _atomic_write_json(self.status_path, self._state)
        except OSError:
            # Recording is diagnostics; a full disk must not abort the run.
            pass

    def _step(self, index: int) -> dict[str, Any] | None:
        steps = self._state["commands"]
        if 1 <= index <= len(steps):
            return steps[index - 1]
        return None

    def __call__(self, event: SetupEvent) -> None:
        """``on_event`` entry point."""
        with self._lock:
            step = self._step(event.index)
            if event.type == "command_started":
                if step is not None:
                    step["status"] = "running"
                self._append_log(f"$ {event.command}\n")
                self._flush()
            elif event.type == "output":
                if event.chunk:
                    self._append_log(event.chunk)
            elif event.type == "command_completed":
                if step is not None:
                    ok = (
                        event.exit_code == 0
                        and not event.timed_out
                        and not event.aborted
                    )
                    step["status"] = "ok" if ok else "failed"
                    step["exit_code"] = event.exit_code
                    step["duration_ms"] = event.duration_ms
                    step["timed_out"] = event.timed_out
                    step["aborted"] = event.aborted
                suffix = (
                    " (timed out)"
                    if event.timed_out
                    else " (aborted)"
                    if event.aborted
                    else ""
                )
                self._append_log(f"→ exit {event.exit_code}{suffix}\n")
                self._flush()

    def _append_log(self, text: str) -> None:
        try:
            with open(self.log_path, "a", encoding="utf-8") as fh:
                fh.write(text)
        except OSError:
            pass

    def finish(self, result: HookResult) -> None:
        with self._lock:
            self._state["status"] = "succeeded" if result.ok else "failed"
            self._state["finished_at"] = time.time()
            self._flush()

    def fail(self, message: str) -> None:
        """The run died outside any command (engine exception)."""
        with self._lock:
            self._state["status"] = "failed"
            self._state["finished_at"] = time.time()
            self._append_log(f"!! {message}\n")
            self._flush()


def read_setup_status(
    worktree_path: str, *, tail_bytes: int = DEFAULT_TAIL_BYTES
) -> dict[str, Any]:
    """The recorded run for ``worktree_path`` plus the last ``tail_bytes`` of its log.

    ``worktree_path`` may be a folder *inside* the worktree (a monorepo session's
    cwd is ``<worktree>/apps/web``; the record is keyed by the worktree root), so
    the lookup walks up to the nearest ancestor with a record.
    ``{"status": "none"}`` when nothing was ever recorded (no config, untrusted,
    or an old daemon ran it in the client's terminal).
    """
    record_dir = _find_record_dir(worktree_path)
    if record_dir is None:
        return {"status": "none"}
    try:
        state = json.loads((record_dir / "status.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"status": "none"}
    if not isinstance(state, dict):
        return {"status": "none"}
    tail = ""
    try:
        log_path = record_dir / "output.log"
        size = log_path.stat().st_size
        with open(log_path, "rb") as fh:
            if size > tail_bytes:
                fh.seek(size - tail_bytes)
            tail = fh.read().decode("utf-8", errors="replace")
            if size > tail_bytes:
                # Drop the partial first line so the tail starts clean.
                nl = tail.find("\n")
                tail = tail[nl + 1 :] if nl != -1 else tail
    except OSError:
        pass
    state["output_tail"] = tail
    state["log_path"] = str(record_dir / "output.log")
    return state


def clear_setup_record(worktree_path: str) -> None:
    """Forget a worktree's run record (on worktree removal). Best-effort."""
    record_dir = _record_dir(worktree_path)
    for name in ("status.json", "status.json.tmp", "output.log"):
        try:
            (record_dir / name).unlink()
        except OSError:
            pass
    try:
        record_dir.rmdir()
    except OSError:
        pass
