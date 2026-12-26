"""Keep the machine's model lists current: probe each agent CLI when it changed.

Codex lists its permission modes too, which go with its models everywhere below.

The daemon asks every installed agent it can list without a session (see
``integrations/headless/model_discovery.py``) once when it starts, and again
whenever a client opens the new-session screen (the ``refresh-agent-models``
RPC). Each answer is remembered with a fingerprint of the CLI binary and the
agent's own config files, so a repeat request only costs a few ``stat`` calls:
the CLI runs again only after it was upgraded, re-configured or signed in to
another account. Nothing polls.

A probe's result goes to the servers process (``PUT /machines/{id}/agent-models
/{agent}``) with a ``probe`` marker, which makes it the row's authority (a
session's report then only adds to it), and back to the caller directly so the
picker doesn't wait for a second round trip.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Optional

from protocol.agent_models import normalize_model_entries, visible_entries
from vicoa.agent_install import is_managed_path

logger = logging.getLogger(__name__)

#: Agents whose models can be listed without a session. ACP agents need a
#: ``session/new`` and are probed on their own terms (``provider_ops``).
PROBED_AGENTS: tuple[str, ...] = (
    "claude",
    "codex",
    "pi",
    "omp",
    "antigravity",
    "opencode",
)

#: Files whose change can change an agent's list, relative to the home dir:
#: where it keeps the account it is signed in to and the models it is
#: configured with. A missing file is part of the fingerprint too.
_CONFIG_FILES: dict[str, tuple[str, ...]] = {
    "claude": (".claude/settings.json",),
    "codex": (".codex/auth.json", ".codex/config.toml"),
    "pi": (".pi/agent/auth.json", ".pi/agent/settings.json", ".pi/agent/models.json"),
    "omp": (".omp/agent/config.yml",),
    "antigravity": (),
    "opencode": (
        ".config/opencode/config.json",
        ".config/opencode/opencode.json",
        ".config/opencode/opencode.jsonc",
        ".local/share/opencode/auth.json",
    ),
}

FAILURE_BACKOFF_SECONDS = 300.0

#: Where probes run. A fixed folder rather than a fresh temp dir: an agent that
#: records anything about the directory it ran in files it all under one name.
PROBE_DIR = Path.home() / ".vicoa" / "probe"


def fingerprint(agent: str, binary: str, home: Optional[Path] = None) -> str:
    """What the agent's list depends on, as one short hash."""
    home = home or Path.home()
    parts: list[Any] = []
    for path in (binary, *(str(home / rel) for rel in _CONFIG_FILES.get(agent, ()))):
        try:
            resolved = os.path.realpath(path)
            stat = os.stat(resolved)
            parts.append([resolved, stat.st_size, stat.st_mtime_ns])
        except OSError:
            parts.append([path, None])
    encoded = json.dumps(parts, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()[:16]


@dataclass(frozen=True)
class AgentChoices:
    models: list[dict[str, Any]]
    #: Only for an agent whose permission modes differ per machine.
    modes: list[dict[str, Any]] = field(default_factory=list)


def list_choices(
    agent: str, binary: str, env: Mapping[str, str], cwd: str
) -> AgentChoices:
    """Run ``agent``'s listing (``ProbeError`` on failure)."""
    if agent == "codex":
        from integrations.headless import model_discovery as md

        probe = md.probe_codex(binary, env=env, cwd=cwd)
        return AgentChoices(md.codex_entries(probe.models), probe.permissions.entries)
    return AgentChoices(list_models(agent, binary, env, cwd))


def list_models(
    agent: str, binary: str, env: Mapping[str, str], cwd: str
) -> list[dict]:
    from integrations.headless import model_discovery as md

    if agent == "claude":
        from integrations.headless.claude_model_catalog import live_claude_models

        return live_claude_models(md.probe_claude(binary, env=env, cwd=cwd), env=env)
    if agent in ("pi", "omp"):
        from integrations.headless.pi_family.spec import PI_FAMILY_AGENTS

        spec = PI_FAMILY_AGENTS[agent]
        return md.pi_family_entries(
            md.probe_pi_family(binary, env=env, cwd=cwd),
            accepted_levels=spec.thinking_levels,
        )
    if agent == "antigravity":
        from integrations.headless.antigravity import spec as agy

        return md.antigravity_entries(agy.fetch_models(binary))
    if agent == "opencode":
        # Only Vicoa's copy: its pinned version is known to take --refresh, and
        # just after an install it has never run.
        if is_managed_path(binary):
            md.refresh_opencode_models(binary, env=env, cwd=cwd)
        return md.opencode_entries(md.probe_opencode(binary, env=env, cwd=cwd))
    raise md.ProbeError(f"no model listing for '{agent}'")


@dataclass
class _Known:
    fingerprint: str
    choices: AgentChoices

    def as_result(self) -> dict[str, Any]:
        result: dict[str, Any] = {"models": self.choices.models}
        if self.choices.modes:
            result["modes"] = self.choices.modes
        return result


@dataclass
class _Failure:
    fingerprint: str
    at: float
    error: str


class AgentModelsRefresher:
    """Probe-on-change for one daemon. Thread-safe; one probe per agent at a time.

    ``binary_for`` resolves the CLI a session of that agent would run (None when
    not installed), ``env_for`` the environment to run it with, and ``publish``
    sends a fresh list to the servers process.
    """

    def __init__(
        self,
        *,
        binary_for: Callable[[str], Optional[str]],
        env_for: Callable[[str, str], Mapping[str, str]],
        publish: Callable[[str, AgentChoices, dict[str, Any]], None],
        lister: Callable[
            [str, str, Mapping[str, str], str], AgentChoices
        ] = list_choices,
        clock: Callable[[], float] = time.monotonic,
        probe_dir: Path = PROBE_DIR,
    ) -> None:
        self._binary_for = binary_for
        self._env_for = env_for
        self._publish = publish
        self._lister = lister
        self._clock = clock
        self._probe_dir = probe_dir
        self._guard = threading.Lock()
        self._locks: dict[str, threading.Lock] = {}
        self._known: dict[str, _Known] = {}
        self._failures: dict[str, _Failure] = {}

    def _lock_for(self, agent: str) -> threading.Lock:
        with self._guard:
            return self._locks.setdefault(agent, threading.Lock())

    def refresh(self, agent: str, *, force: bool = False) -> dict[str, Any]:
        """The agent's current list, probing first if anything changed.

        Callers that arrive while a probe is running wait for it and share
        its answer. The result carries ``probed`` (did the CLI run) and, on
        failure, ``error``; ``models`` (and ``modes``, for an agent that lists
        them) is whatever is known.
        """
        result: dict[str, Any] = {"agent": agent}
        if agent not in PROBED_AGENTS:
            result["error"] = "not listable without a session"
            return result
        binary = self._binary_for(agent)
        if not binary:
            result["installed"] = False
            return result
        result["installed"] = True
        with self._lock_for(agent):
            stamp = fingerprint(agent, binary)
            known = self._known.get(agent)
            if known is not None and known.fingerprint == stamp and not force:
                result.update(known.as_result(), probed=False)
                return result
            failure = self._failures.get(agent)
            if (
                failure is not None
                and failure.fingerprint == stamp
                and not force
                and self._clock() - failure.at < FAILURE_BACKOFF_SECONDS
            ):
                result.update(probed=False, error=failure.error)
                if known is not None:
                    result.update(known.as_result())
                return result
            try:
                self._probe_dir.mkdir(parents=True, exist_ok=True)
                listed = self._lister(
                    agent,
                    binary,
                    self._env_for(agent, binary),
                    str(self._probe_dir),
                )
                choices = AgentChoices(
                    normalize_model_entries(listed.models),
                    normalize_model_entries(listed.modes),
                )
                if not choices.models:
                    raise ValueError("the CLI listed no models")
            except Exception as exc:  # noqa: BLE001 - any CLI failure is reported the same way: kept, logged, retried after the backoff
                message = str(exc) or type(exc).__name__
                logger.info("[daemon] model listing for %s failed: %s", agent, message)
                self._failures[agent] = _Failure(stamp, self._clock(), message)
                result.update(probed=True, error=message)
                if known is not None:
                    result.update(known.as_result())
                return result
            self._failures.pop(agent, None)
            known = self._known[agent] = _Known(stamp, choices)
            probe_info = {
                "source": "probe",
                "fingerprint": stamp,
                "probed_at": datetime.now(timezone.utc).isoformat(),
            }
            try:
                self._publish(agent, choices, probe_info)
            except Exception:  # noqa: BLE001 - publishing is a side effect; the caller still gets the list
                logger.debug(
                    "[daemon] model list for %s not published", agent, exc_info=True
                )
            result.update(known.as_result(), probed=True)
            return result

    def refresh_many(
        self, agents: Iterable[str], *, force: bool = False
    ) -> dict[str, dict[str, Any]]:
        """``refresh`` for each agent, results as the RPC returns them.

        The agents are asked at the same time, so a cold call takes as long as
        the slowest CLI rather than all of them in turn.
        """
        wanted = list(dict.fromkeys(agents))
        if not wanted:
            return {}
        with ThreadPoolExecutor(
            max_workers=len(wanted), thread_name_prefix="vicoa-agent-models"
        ) as pool:
            results = list(
                pool.map(lambda agent: self.refresh(agent, force=force), wanted)
            )
        out: dict[str, dict[str, Any]] = {}
        for agent, result in zip(wanted, results):
            if "models" in result:
                result["models"] = visible_entries(
                    agent, result["models"], include_hidden=True
                )
            out[agent] = result
        return out

    def refresh_in_background(self, agents: Iterable[str]) -> None:
        """``refresh`` each agent on a worker thread, one after another."""
        wanted = [a for a in agents if a in PROBED_AGENTS]
        if not wanted:
            return

        def _run() -> None:
            for agent in wanted:
                try:
                    self.refresh(agent)
                except Exception:  # noqa: BLE001 - one agent's failure must not stop the rest
                    logger.debug(
                        "[daemon] background model listing for %s failed",
                        agent,
                        exc_info=True,
                    )

        threading.Thread(target=_run, name="vicoa-agent-models", daemon=True).start()


def rpc_agents_param(params: Mapping[str, Any]) -> list[str]:
    """The agents a ``refresh-agent-models`` call names (all probed ones if none)."""
    raw = params.get("agents")
    if raw is None and params.get("agent"):
        raw = [params.get("agent")]
    if not isinstance(raw, list):
        return list(PROBED_AGENTS)
    out: list[str] = []
    for item in raw:
        if isinstance(item, str) and item.strip():
            name = item.strip().lower()
            if name not in out:
                out.append(name)
    return out
