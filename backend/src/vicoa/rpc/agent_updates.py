"""Which version of each agent CLI this machine runs, and updating it.

Read when someone opens Settings → Providers (the ``agent-status`` RPC), never
on a timer: a version is a subprocess and the newest release is a web request.
Both are remembered, the version until the binary changes and the release for
an hour.

An update runs the CLI's own updater (``codex update``), which knows how it was
installed. It is offered only for a CLI the user installed: Vicoa's own copies
and the build inside the Claude SDK change with a Vicoa release.
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable, Literal, Mapping, Optional

import requests

from vicoa.rpc.worktree_setup import strip_ansi, terminate_tree

logger = logging.getLogger(__name__)

VERSION_TIMEOUT_SECONDS = 10.0
UPDATE_TIMEOUT_SECONDS = 15 * 60.0
RELEASE_TIMEOUT_SECONDS = 5.0
RELEASE_KEPT_SECONDS = 60 * 60.0
RELEASE_RETRY_SECONDS = 5 * 60.0
#: How long a finished update is still news.
UPDATE_KEPT_SECONDS = 10 * 60.0
_OUTPUT_LINES = 40

_VERSION_RE = re.compile(r"\d+(?:\.\d+)+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?")


@dataclass(frozen=True)
class Updater:
    """How one agent's CLI updates itself."""

    args: tuple[str, ...]
    npm_package: str
    #: Its updater also upgrades a Homebrew install.
    homebrew: bool = False


UPDATERS: Mapping[str, Updater] = {
    "claude": Updater(("update",), "@anthropic-ai/claude-code", homebrew=True),
    "codex": Updater(("update",), "@openai/codex", homebrew=True),
    # Not on Homebrew, where the formula moved on to OpenCode 2 and Vicoa
    # drives OpenCode 1. Without --major the updater stays on 1.
    "opencode": Updater(("upgrade",), "opencode-ai"),
    "pi": Updater(("update", "--self"), "@earendil-works/pi-coding-agent"),
    "omp": Updater(("update",), "@oh-my-pi/pi-coding-agent"),
    "copilot": Updater(("update",), "@github/copilot"),
}


def parse_version(text: str) -> Optional[str]:
    """The version in a CLI's ``--version`` output."""
    match = _VERSION_RE.search(text)
    return match.group(0) if match else None


def is_newer(candidate: str, installed: str) -> bool:
    """Whether ``candidate`` is a later release than ``installed``.

    A prerelease comes before the release with the same numbers.
    """

    def key(version: str) -> tuple[list[int], bool]:
        numbers, _, prerelease = version.partition("-")
        return [int(n) for n in numbers.split(".")], not prerelease

    return key(candidate) > key(installed)


def release_channel(agent: str) -> str:
    """The npm tag ``agent``'s updater follows: Claude Code has a setting for it."""
    if agent != "claude":
        return "latest"
    try:
        settings = json.loads((Path.home() / ".claude" / "settings.json").read_text())
    except (OSError, ValueError):
        return "latest"
    stable = isinstance(settings, dict) and settings.get("autoUpdatesChannel")
    return "stable" if stable == "stable" else "latest"


def release_url(agent: str, binary: str, *, channel: str = "latest") -> Optional[str]:
    """Where to read the newest version ``agent``'s updater would install.

    None when there is no updater for this install.
    """
    updater = UPDATERS.get(agent)
    if updater is None:
        return None
    parts = Path(os.path.realpath(binary)).parts
    if "Caskroom" in parts and updater.homebrew:
        cask = parts[parts.index("Caskroom") + 1]
        return f"https://formulae.brew.sh/api/cask/{cask}.json"
    if "Caskroom" in parts or "Cellar" in parts:
        return None
    return f"https://registry.npmjs.org/{updater.npm_package}/{channel}"


def fetch_release(url: str) -> Optional[str]:
    """The version a release feed names (npm and Homebrew both say ``version``)."""
    try:
        response = requests.get(
            url, headers={"User-Agent": "vicoa"}, timeout=RELEASE_TIMEOUT_SECONDS
        )
        response.raise_for_status()
        version = response.json().get("version")
    except (requests.RequestException, ValueError, AttributeError) as exc:
        logger.info("[daemon] no release version from %s: %s", url, exc)
        return None
    return parse_version(version) if isinstance(version, str) else None


@dataclass
class _Update:
    before: Optional[str]
    phase: Literal["running", "done", "failed"] = "running"
    error: Optional[str] = None
    ended: float = 0.0
    output: deque[str] = field(default_factory=lambda: deque(maxlen=_OUTPUT_LINES))

    def to_dict(self) -> dict[str, Any]:
        wire: dict[str, Any] = {"phase": self.phase, "output": "\n".join(self.output)}
        if self.error:
            wire["error"] = self.error
        return wire


class AgentUpdates:
    """Versions and updates for one daemon's agents. Thread-safe.

    ``binary_for`` resolves the CLI whose version is the agent's (None when
    there is none to ask), ``env_for`` the environment to run it with,
    ``ships_with_vicoa`` whether a CLI is Vicoa's own copy, and ``on_updated``
    is told when an updater finished.
    """

    def __init__(
        self,
        *,
        binary_for: Callable[[str], Optional[str]],
        env_for: Callable[[str, str], Mapping[str, str]],
        ships_with_vicoa: Callable[[str], bool],
        on_updated: Callable[[str], None],
        fetch: Callable[[str], Optional[str]] = fetch_release,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._binary_for = binary_for
        self._env_for = env_for
        self._ships_with_vicoa = ships_with_vicoa
        self._on_updated = on_updated
        self._fetch = fetch
        self._clock = clock
        self._lock = threading.Lock()
        self._versions: dict[tuple[str, int, int], Optional[str]] = {}
        self._releases: dict[str, tuple[float, Optional[str]]] = {}
        self._updates: dict[str, _Update] = {}

    def status(self, agent: str) -> dict[str, Any]:
        """``version``, ``latest`` when an update can be started (never for
        Vicoa's own copy), and ``update`` for the last one started."""
        update = self._updates.get(agent)
        if update is not None and update.phase == "running":
            # The CLI is being replaced under us; don't run it.
            return {"version": update.before, "update": update.to_dict()}
        result: dict[str, Any] = {}
        if update is not None and self._clock() - update.ended < UPDATE_KEPT_SECONDS:
            result["update"] = update.to_dict()
        binary = self._binary_for(agent)
        if binary is None:
            return result
        version = self._version(agent, binary)
        result["version"] = version
        if self._ships_with_vicoa(binary):
            return result
        latest = self._latest(agent, binary)
        if latest and version and is_newer(latest, version):
            result["latest"] = latest
        return result

    def status_many(self, agents: Iterable[str]) -> dict[str, dict[str, Any]]:
        """``status`` for each agent, asked at the same time."""
        wanted = list(dict.fromkeys(agents))
        if not wanted:
            return {}
        with ThreadPoolExecutor(
            max_workers=min(len(wanted), 8), thread_name_prefix="vicoa-agent-status"
        ) as pool:
            return dict(zip(wanted, pool.map(self.status, wanted)))

    def start(self, agent: str) -> dict[str, Any]:
        """Run ``agent``'s updater in the background; ``status`` follows it."""
        updater = UPDATERS.get(agent)
        binary = self._binary_for(agent)
        if (
            updater is None
            or binary is None
            or self._ships_with_vicoa(binary)
            or release_url(agent, binary) is None
        ):
            return {"error": f"Vicoa can't update {agent} on this machine."}
        before = self._version(agent, binary)
        with self._lock:
            running = self._updates.get(agent)
            if running is not None and running.phase == "running":
                return {"update": running.to_dict()}
            update = self._updates[agent] = _Update(before)
        threading.Thread(
            target=self._run,
            args=(agent, [binary, *updater.args], binary, update),
            name=f"vicoa-update-{agent}",
            daemon=True,
        ).start()
        return {"update": update.to_dict()}

    def _version(self, agent: str, binary: str) -> Optional[str]:
        try:
            resolved = os.path.realpath(binary)
            stat = os.stat(resolved)
        except OSError:
            return None
        key = (resolved, stat.st_size, stat.st_mtime_ns)
        if key not in self._versions:
            version = self._ask_version(agent, binary)
            if version is None:
                return None
            self._versions[key] = version
        return self._versions[key]

    def _ask_version(self, agent: str, binary: str) -> Optional[str]:
        try:
            result = subprocess.run(
                [binary, "--version"],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                errors="replace",
                timeout=VERSION_TIMEOUT_SECONDS,
                env=self._cli_env(agent, binary),
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.SubprocessError) as exc:
            logger.info("[daemon] %s --version failed: %s", agent, exc)
            return None
        if result.returncode != 0:
            return None
        return parse_version(result.stdout) or parse_version(result.stderr)

    def _latest(self, agent: str, binary: str) -> Optional[str]:
        url = release_url(agent, binary, channel=release_channel(agent))
        if url is None:
            return None
        known = self._releases.get(url)
        if known is not None:
            at, version = known
            kept = RELEASE_KEPT_SECONDS if version else RELEASE_RETRY_SECONDS
            if self._clock() - at < kept:
                return version
        version = self._fetch(url)
        self._releases[url] = (self._clock(), version)
        return version

    def _cli_env(self, agent: str, binary: str) -> dict[str, str]:
        """The CLI's own folder comes first on PATH: that is where a CLI that
        npm installed finds the ``node`` and ``npm`` it belongs to."""
        env = dict(self._env_for(agent, binary))
        path = [os.path.dirname(binary), env.get("PATH", "")]
        env["PATH"] = os.pathsep.join(p for p in path if p)
        return env

    def _run(
        self, agent: str, command: list[str], binary: str, update: _Update
    ) -> None:
        # Its own session, so a daemon restart doesn't cut an install in half.
        own_session: dict[str, Any] = (
            {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
            if os.name == "nt"
            else {"start_new_session": True}
        )
        timed_out = threading.Event()
        try:
            process = subprocess.Popen(
                command,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                errors="replace",
                env=self._cli_env(agent, binary),
                **own_session,
            )
        except OSError as exc:
            update.error = str(exc)
            update.ended = self._clock()
            update.phase = "failed"
            return

        def _give_up() -> None:
            timed_out.set()
            terminate_tree(process)

        timer = threading.Timer(UPDATE_TIMEOUT_SECONDS, _give_up)
        timer.daemon = True
        timer.start()
        try:
            for line in process.stdout or ():
                text = strip_ansi(line).strip()
                if text:
                    update.output.append(text)
            code = process.wait()
        finally:
            timer.cancel()
        if timed_out.is_set():
            update.error = "The updater took too long and was stopped."
        elif code != 0:
            update.error = f"The updater stopped with exit code {code}."
        logger.info("[daemon] %s update ended with exit code %s", agent, code)
        try:
            self._on_updated(agent)
        finally:
            update.ended = self._clock()
            update.phase = "failed" if update.error else "done"
