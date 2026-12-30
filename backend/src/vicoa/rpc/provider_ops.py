"""Machine-local provider management — the ops behind Settings → Providers'
Add / Remove / Check buttons and the ``vicoa provider`` CLI.

A "provider" here is an ACP agent the daemon on *this* machine can launch:
either a built-in row of ``GENERIC_ACP_AGENTS`` or an entry under
``agents.providers`` in ``~/.vicoa/config.json`` (see
:mod:`protocol.provider_overrides`). These functions read and write that file
and never touch the network, so they serve the daemon RPC and the CLI alike —
same posture as :mod:`vicoa.rpc.plugin_ops`.

``provider_add`` writes exactly the hand-editable shape the docs describe, so
an entry added from the catalog and one typed by hand are indistinguishable
afterwards. ``provider_probe`` is the piece track A lacked: it spawns the
agent once and runs the same ``initialize`` → ``session/new`` handshake a
session would (:mod:`integrations.headless.acp_handshake`), reporting where
it stopped and what the agent said. Without it "added" only meant "the id
is in a file".
"""

from __future__ import annotations

import logging
import re
import shutil
import threading
import time
from collections import deque
from concurrent.futures import Future
from pathlib import Path
from typing import Any, Callable, Optional

from integrations.headless.acp_client import ACPClient, ACPError, ACPMethodNotFound
from integrations.headless.acp_handshake import (
    initialize_payloads,
    is_auth_required_error,
    session_current_model,
    session_efforts,
    session_models,
    session_modes,
)
from integrations.headless.generic_acp import (
    GENERIC_ACP_AGENTS,
    GenericAgentSpec,
    effective_acp_agents,
    resolve_agent_binary,
)
from protocol.acp_catalog import install_hint_for
from vicoa.rpc.agent_models import PROBE_DIR
from protocol.provider_overrides import (
    ACP_SENTINEL,
    is_valid_provider_id,
    validate_provider,
)

logger = logging.getLogger(__name__)

_BUILTIN_IDS = frozenset(GENERIC_ACP_AGENTS)

#: Default ceiling for one probe. Gemini's spec asks for 180s on a cold start;
#: a probe that takes longer than this is a failure the user needs to see.
DEFAULT_PROBE_TIMEOUT_SECONDS = 60.0
MAX_PROBE_TIMEOUT_SECONDS = 600.0
#: How long a failed check is still worth showing: the user may have fixed the
#: cause (signed in) without Vicoa seeing it.
FAILED_CHECK_KEPT_SECONDS = 10 * 60.0
_STDERR_TAIL_LINES = 20


# ----------------------------------------------------------------------------
# Config file access
# ----------------------------------------------------------------------------


def _read_providers_section() -> dict[str, Any]:
    from vicoa.cli import load_user_config

    agents = load_user_config().get("agents")
    if not isinstance(agents, dict):
        return {}
    providers = agents.get("providers")
    return dict(providers) if isinstance(providers, dict) else {}


def _write_providers_section(providers: dict[str, Any]) -> None:
    """Replace ``agents.providers`` while keeping any sibling ``agents.*`` keys."""
    from vicoa.cli import load_user_config, save_user_config

    agents = load_user_config().get("agents")
    agents = dict(agents) if isinstance(agents, dict) else {}
    agents["providers"] = providers
    save_user_config({"agents": agents})


def _which() -> Callable[[str], Optional[str]]:
    """Binary lookup that sees npm/nvm/volta installs a launchd PATH hides."""
    from vicoa.utils import find_npm_cli

    return find_npm_cli


# ----------------------------------------------------------------------------
# List
# ----------------------------------------------------------------------------


def _describe(
    provider_id: str,
    spec: GenericAgentSpec,
    *,
    source: str,
    enabled: bool,
    which: Callable[[str], Optional[str]],
) -> dict[str, Any]:
    binary = resolve_agent_binary(spec, which=which) if enabled else None
    return {
        "id": provider_id,
        "label": spec.display_name,
        "source": source,
        "enabled": enabled,
        "installed": binary is not None,
        "binary": binary,
        "command": [spec.binaries[0], *spec.acp_args],
        "install_hint": spec.install_hint,
    }


def provider_list() -> dict[str, Any]:
    """Every ACP provider this machine knows, with install state.

    ``source`` is ``"builtin"`` for Vicoa's own table (possibly overridden by
    config), ``"config"`` for an id that exists only in the file. Disabled
    entries are listed with ``enabled: false`` so the UI can offer to
    re-enable them.
    """
    which = _which()
    section = _read_providers_section()
    effective = effective_acp_agents(refresh=True)
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for provider_id, spec in effective.items():
        rows.append(
            _describe(
                provider_id,
                spec,
                source="builtin" if provider_id in _BUILTIN_IDS else "config",
                enabled=True,
                which=which,
            )
        )
        seen.add(provider_id)
    # `enabled: false` entries are popped from the effective table; surface
    # them so they can be turned back on without a text editor.
    for provider_id, raw in section.items():
        if provider_id in seen or not isinstance(raw, dict):
            continue
        if raw.get("enabled") is not False:
            continue  # malformed — the daemon log has the reason
        base = GENERIC_ACP_AGENTS.get(provider_id)
        rows.append(
            {
                "id": provider_id,
                "label": str(
                    raw.get("label") or (base.display_name if base else provider_id)
                ),
                "source": "builtin" if provider_id in _BUILTIN_IDS else "config",
                "enabled": False,
                "installed": False,
                "binary": None,
                "command": list(
                    raw.get("command")
                    or ([] if base is None else [base.binaries[0], *base.acp_args])
                ),
                "install_hint": str(
                    raw.get("install_hint") or (base.install_hint if base else "")
                ),
            }
        )
    return {"providers": rows}


# ----------------------------------------------------------------------------
# Add / remove / enable
# ----------------------------------------------------------------------------


def provider_config_from_request(entry: dict[str, Any]) -> dict[str, Any]:
    """Turn an add request into the ``agents.providers[id]`` value.

    Accepts a catalog entry verbatim (``label`` / ``command`` / ``env`` /
    ``description`` / ``install_url``) or the config shape itself (``extends``
    / ``install_hint``). ``install_url`` is folded into ``install_hint`` and
    dropped: the config file stores what to *tell* the user, not a URL the
    UI happens to link.
    """
    config: dict[str, Any] = {}
    extends = entry.get("extends")
    config["extends"] = str(extends) if extends else ACP_SENTINEL
    for key in ("label", "description", "command", "env", "initialize_timeout_seconds"):
        if entry.get(key) not in (None, "", [], {}):
            config[key] = entry[key]
    hint = entry.get("install_hint")
    if not hint and entry.get("install_url"):
        hint = install_hint_for(entry)
    if hint:
        config["install_hint"] = hint
    return config


def provider_add(entry: dict[str, Any], *, overwrite: bool = False) -> dict[str, Any]:
    """Add (or, with ``overwrite``, replace) one provider in the config file.

    ``entry`` must carry ``id``; the rest is validated by
    :func:`protocol.provider_overrides.validate_provider` — the same gate the
    daemon applies when it reads the file, so nothing this writes can be
    rejected later. Returns the row :func:`provider_list` would show, so the
    caller learns at once whether the binary is already there.
    """
    if not isinstance(entry, dict):
        return {"error": "entry must be an object"}
    provider_id = str(entry.get("id") or "").strip()
    if not is_valid_provider_id(provider_id):
        return {"error": "provider id must match ^[a-z][a-z0-9-]*$"}

    section = _read_providers_section()
    if provider_id in section and not overwrite:
        return {"error": f"provider '{provider_id}' is already in your config"}
    if provider_id in _BUILTIN_IDS and "extends" not in entry:
        # Overriding a built-in is a different, rarer thing (a nightly binary,
        # a proxy env). The catalog never does it; a CLI user can pass the
        # config shape explicitly.
        return {
            "error": f"'{provider_id}' is a built-in agent; edit ~/.vicoa/config.json to override it"
        }

    config = provider_config_from_request(entry)
    clean, errors = validate_provider(provider_id, config, builtin_ids=_BUILTIN_IDS)
    if clean is None:
        return {"error": "; ".join(errors) or "invalid provider"}
    clean.pop("id", None)

    section[provider_id] = clean
    _write_providers_section(section)
    spec = effective_acp_agents(refresh=True).get(provider_id)
    if spec is None:  # cannot happen after validate_provider, but never 500
        return {"error": f"provider '{provider_id}' did not load; see the daemon log"}
    row = _describe(provider_id, spec, source="config", enabled=True, which=_which())
    row["warnings"] = errors
    return row


def provider_remove(provider_id: str) -> dict[str, Any]:
    """Delete a provider's entry from the config file.

    For a built-in id this drops the *override* (the agent reverts to
    Vicoa's own definition) — the built-in itself cannot be removed, only
    hidden with ``enabled: false``.
    """
    section = _read_providers_section()
    if provider_id not in section:
        if provider_id in _BUILTIN_IDS:
            return {
                "error": f"'{provider_id}' is built in; disable it instead of removing it"
            }
        return {"error": f"provider '{provider_id}' is not in your config"}
    del section[provider_id]
    _write_providers_section(section)
    effective_acp_agents(refresh=True)
    return {"id": provider_id, "removed": True}


def provider_set_enabled(provider_id: str, enabled: bool) -> dict[str, Any]:
    """Hide or un-hide a provider without losing its definition."""
    section = _read_providers_section()
    raw = section.get(provider_id)
    if raw is None and provider_id not in _BUILTIN_IDS:
        return {"error": f"provider '{provider_id}' is not in your config"}
    raw = dict(raw) if isinstance(raw, dict) else {}
    if enabled:
        raw.pop("enabled", None)
        if not raw and provider_id in _BUILTIN_IDS:
            section.pop(provider_id, None)  # bare `{}` override adds nothing
        else:
            section[provider_id] = raw
    else:
        raw["enabled"] = False
        section[provider_id] = raw
    _write_providers_section(section)
    effective_acp_agents(refresh=True)
    return {"id": provider_id, "enabled": enabled}


# ----------------------------------------------------------------------------
# Probe
# ----------------------------------------------------------------------------


def _refuse_agent_request(
    method: str, _params: dict[str, Any]
) -> Optional[dict[str, Any]]:
    # A probe never prompts and never runs anything for the agent. Anything it
    # asks for before the first prompt is answered "not supported" so it can
    # decide for itself rather than hang on us.
    raise ACPMethodNotFound(method)


def provider_probe(
    provider_id: str,
    *,
    cwd: Optional[str] = None,
    timeout: Optional[float] = None,
) -> dict[str, Any]:
    """Launch a provider once and run the session handshake against it.

    Stages, in order — the result names the one it stopped at:

    ``binary``       the launcher is not on this machine (or not on PATH)
    ``spawn``        it is, but the process would not start
    ``initialize``   started, but never answered ``initialize`` (wrong flags,
                     not actually an ACP server, crashed — see ``stderr``)
    ``session_new``  handshake fine, but no session. ``auth_required`` when
                     it needs signing in, with ``auth_command`` (what to run
                     in a terminal) or ``auth_message`` (the agent's own
                     words) when the agent gave one
    ``ok``           the agent is usable; ``models`` / ``modes`` are what a
                     session would get. The model the session started on
                     carries the efforts the agent offered for it.

    ``cwd`` defaults to ``~/.vicoa/probe``, a folder of its own so the probe
    never touches a project, and always the same one, so an agent that files
    its sessions by folder keeps a probe's under one name. The probe's session
    is closed afterwards when the agent supports ``session/close``. Some agents
    care about the directory (trust prompts, project config), so a caller may
    pass a real one.
    """
    spec = effective_acp_agents().get(provider_id)
    if spec is None:
        return {"error": f"unknown provider '{provider_id}'"}

    result: dict[str, Any] = {
        "id": provider_id,
        "label": spec.display_name,
        "ok": False,
        "stage": "binary",
        "installed": False,
        "command": [spec.binaries[0], *spec.acp_args],
    }
    binary = resolve_agent_binary(spec, which=_which())
    if binary is None:
        tried = "', '".join(spec.binaries)
        result["error"] = (
            f"'{tried}' is not installed or not on the daemon's PATH. {spec.install_hint}".strip()
        )
        return result
    result["installed"] = True
    result["binary"] = binary
    command = [binary, *spec.acp_args]
    result["command"] = command

    budget = (
        float(timeout)
        if timeout
        else spec.initialize_timeout_seconds or DEFAULT_PROBE_TIMEOUT_SECONDS
    )
    budget = max(1.0, min(budget, MAX_PROBE_TIMEOUT_SECONDS))

    stderr_tail: deque[str] = deque(maxlen=_STDERR_TAIL_LINES)
    if not cwd:
        PROBE_DIR.mkdir(parents=True, exist_ok=True)
        cwd = str(PROBE_DIR)
    started = time.monotonic()

    client = ACPClient(
        command=command,
        cwd=cwd,
        env=dict(spec.env),
        on_request=_refuse_agent_request,
        on_error=lambda line: stderr_tail.append(line.rstrip()),
        log_func=lambda msg: logger.debug("[probe %s] %s", provider_id, msg),
    )
    try:
        result["stage"] = "spawn"
        try:
            client.start()
        except Exception as exc:
            result["error"] = f"could not start '{command[0]}': {exc}"
            return result

        result["stage"] = "initialize"
        try:
            init_result = _initialize(client, started + budget)
        except ACPError as exc:
            result["error"] = _explain_failure(
                f"no answer to initialize within {budget:.0f}s"
                if "timed out" in str(exc).lower()
                else str(exc),
                client,
                stderr_tail,
            )
            return result
        result["protocol_version"] = init_result.get("protocolVersion")
        agent_info = init_result.get("agentInfo")
        if isinstance(agent_info, dict):
            result["agent"] = {
                k: str(v)
                for k, v in agent_info.items()
                if k in ("name", "title", "version") and v
            }
        auth_methods = _auth_methods(init_result)
        result["auth_methods"] = auth_methods

        result["stage"] = "session_new"
        params = {"cwd": cwd, "mcpServers": []}
        try:
            session = _session_new(
                client, params, budget - (time.monotonic() - started)
            )
        except ACPError as exc:
            if is_auth_required_error(exc) and auth_methods:
                try:
                    session = _sign_in_and_open(
                        client, params, auth_methods[0], started + budget
                    )
                except ACPError as auth_exc:
                    result.update(_sign_in_needed(auth_exc, init_result))
                    result["error"] = _explain_failure(
                        f"needs authentication ({', '.join(auth_methods)}); "
                        f"log in with the agent's own CLI on this machine first. {auth_exc}",
                        client,
                        stderr_tail,
                    )
                    return result
            else:
                if is_auth_required_error(exc):
                    result.update(_sign_in_needed(exc, init_result))
                result["error"] = _explain_failure(str(exc), client, stderr_tail)
                return result

        result["ok"] = True
        result["stage"] = "ok"
        result["session_id"] = session.get("sessionId")
        result["models"] = _models_with_efforts(session)
        result["modes"] = session_modes(session)
        if _supports_session_close(init_result):
            _close_session(client, str(session.get("sessionId")))
        return result
    finally:
        result["elapsed_ms"] = int((time.monotonic() - started) * 1000)
        if stderr_tail:
            result["stderr"] = list(stderr_tail)
        try:
            client.stop()
        except Exception:
            logger.debug("probe %s: stop failed", provider_id, exc_info=True)


def provider_ask(
    provider_id: str, prompt: str, *, model: Optional[str], timeout: float
) -> str:
    """What the provider answers to one prompt; ``ACPError`` when it can't be asked.

    Nothing it wants to run is run for it, and its session is closed afterwards.
    """
    spec = effective_acp_agents().get(provider_id)
    if spec is None:
        raise ACPError(f"unknown provider '{provider_id}'")
    binary = resolve_agent_binary(spec, which=_which())
    if binary is None:
        raise ACPError(f"'{spec.binaries[0]}' is not installed")

    said: list[str] = []

    def _listen(method: str, params: dict[str, Any]) -> None:
        update = params.get("update") if method == "session/update" else None
        if not isinstance(update, dict):
            return
        content = update.get("content")
        if update.get("sessionUpdate") == "agent_message_chunk" and isinstance(
            content, dict
        ):
            said.append(str(content.get("text") or ""))

    deadline = time.monotonic() + timeout
    PROBE_DIR.mkdir(parents=True, exist_ok=True)
    params = {"cwd": str(PROBE_DIR), "mcpServers": []}
    client = ACPClient(
        command=[binary, *spec.acp_args],
        cwd=str(PROBE_DIR),
        env=dict(spec.env),
        on_notification=_listen,
        on_request=_refuse_to_act,
        log_func=lambda msg: logger.debug("[ask %s] %s", provider_id, msg),
    )
    try:
        client.start()
    except OSError as exc:
        raise ACPError(f"could not start '{binary}': {exc}") from exc
    try:
        init_result = _initialize(client, deadline)
        try:
            session = _session_new(client, params, deadline - time.monotonic())
        except ACPError as exc:
            methods = _auth_methods(init_result)
            if not methods or not is_auth_required_error(exc):
                raise
            session = _sign_in_and_open(client, params, methods[0], deadline)
        session_id = str(session["sessionId"])
        if model:
            _choose_model(client, session, model)
        said.clear()
        client.send_request(
            "session/prompt",
            {"sessionId": session_id, "prompt": [{"type": "text", "text": prompt}]},
            timeout=max(1.0, deadline - time.monotonic()),
        ).raise_for_error()
        if _supports_session_close(init_result):
            _close_session(client, session_id)
        return "".join(said)
    finally:
        client.stop()


def _refuse_to_act(method: str, params: dict[str, Any]) -> Optional[dict[str, Any]]:
    if method == "session/request_permission":
        for option in params.get("options") or []:
            if isinstance(option, dict) and str(option.get("kind")).startswith(
                "reject"
            ):
                chosen = {"outcome": "selected", "optionId": option.get("optionId")}
                return {"outcome": chosen}
    raise ACPMethodNotFound(method)


def _choose_model(client: ACPClient, session: dict[str, Any], model: str) -> None:
    """An agent that doesn't offer it keeps its own default."""
    for option in session.get("configOptions") or []:
        if not isinstance(option, dict) or option.get("category") != "model":
            continue
        offered = [
            choice.get("value")
            for choice in option.get("options") or []
            if isinstance(choice, dict)
        ]
        if model not in offered or option.get("currentValue") == model:
            return
        try:
            client.send_request(
                "session/set_config_option",
                {
                    "sessionId": session["sessionId"],
                    "configId": option.get("id"),
                    "value": model,
                },
                timeout=10.0,
            ).raise_for_error()
        except ACPError as exc:
            logger.info("model %s was not taken: %s", model, exc)
        return


class ProviderChecks:
    """One probe per provider at a time: a second caller gets the first one's
    answer, so using a provider right after adding it doesn't start the agent
    twice. ``on_result`` sees every answer before anyone else does.
    """

    def __init__(
        self,
        on_result: Callable[[dict[str, Any]], None],
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._on_result = on_result
        self._clock = clock
        self._lock = threading.Lock()
        self._running: dict[str, Future[dict[str, Any]]] = {}
        self._last: dict[str, tuple[float, dict[str, Any]]] = {}

    def run(self, provider_id: str, **options: Any) -> dict[str, Any]:
        with self._lock:
            running = self._running.get(provider_id)
            if running is None:
                mine: Future[dict[str, Any]] = Future()
                self._running[provider_id] = mine
        if running is not None:
            return running.result()
        try:
            result = provider_probe(provider_id=provider_id, **options)
            self._on_result(result)
        except BaseException as exc:
            with self._lock:
                del self._running[provider_id]
            mine.set_exception(exc)
            raise
        with self._lock:
            del self._running[provider_id]
            # A missing CLI is not kept: `available_agents` already says so, and
            # installing it later would not clear this.
            if result.get("installed"):
                self._last[provider_id] = (self._clock(), result)
        mine.set_result(result)
        return result

    def start(self, provider_id: str) -> None:
        def _run() -> None:
            try:
                self.run(provider_id)
            except Exception:  # noqa: BLE001 - nobody waits for this thread; the log is where it can be read
                logger.warning("check of %s failed", provider_id, exc_info=True)

        threading.Thread(
            target=_run, name=f"vicoa-probe-{provider_id}", daemon=True
        ).start()

    def forget(self, provider_id: str) -> None:
        with self._lock:
            self._last.pop(provider_id, None)

    def status(self, provider_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            if provider_id in self._running:
                return {"running": True}
            last = self._last.get(provider_id)
        if last is None:
            return None
        at, result = last
        if not result["ok"] and self._clock() - at > FAILED_CHECK_KEPT_SECONDS:
            return None
        kept = (
            "ok",
            "stage",
            "error",
            "stderr",
            "auth_required",
            "auth_command",
            "auth_message",
        )
        status = {key: result[key] for key in kept if key in result}
        version = (result.get("agent") or {}).get("version")
        if version:
            status["version"] = version
        return status


def _models_with_efforts(session: dict[str, Any]) -> list[dict[str, Any]]:
    """The session's models, the one it started on with the efforts the agent
    offered for it (its ``thought_level`` option) and the one it started at.
    Other models' efforts are unknown until a session runs them."""
    models: list[dict[str, Any]] = [dict(m) for m in session_models(session)]
    efforts, current_effort = session_efforts(session)
    current_model = session_current_model(session)
    if not efforts or not current_model:
        return models
    for model in models:
        if model.get("id") == current_model:
            model["efforts"] = efforts
            if current_effort:
                model["default_effort"] = current_effort
    return models


def _initialize(client: ACPClient, deadline: float) -> dict[str, Any]:
    last_error = ACPError("initialize timed out")
    for payload in initialize_payloads():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        try:
            response = client.send_request("initialize", payload, timeout=remaining)
            response.raise_for_error()
            return response.result or {}
        except ACPError as exc:
            last_error = exc
            if client.process is not None and client.process.poll() is not None:
                break  # it died; retrying a payload will not help
    raise last_error


def _auth_methods(init_result: dict[str, Any]) -> list[str]:
    return [
        str(m.get("id"))
        for m in (init_result.get("authMethods") or [])
        if isinstance(m, dict) and m.get("id")
    ]


def _sign_in_and_open(
    client: ACPClient, params: dict[str, Any], method: str, deadline: float
) -> dict[str, Any]:
    auth = client.send_request(
        "authenticate",
        {"methodId": method},
        timeout=max(1.0, deadline - time.monotonic()),
    )
    auth.raise_for_error()
    return _session_new(client, params, deadline - time.monotonic())


def _supports_session_close(init_result: dict[str, Any]) -> bool:
    capabilities = init_result.get("agentCapabilities")
    session_caps = (
        capabilities.get("sessionCapabilities")
        if isinstance(capabilities, dict)
        else None
    )
    return isinstance(session_caps, dict) and "close" in session_caps


def _close_session(client: ACPClient, session_id: str) -> None:
    """End the probe's session the agent's way, so it doesn't linger in the
    agent's own session list. Best effort: the process is stopped next anyway."""
    try:
        client.send_request("session/close", {"sessionId": session_id}, timeout=5.0)
    except ACPError as exc:
        logger.debug("probe: session/close refused: %s", exc)


def _session_new(
    client: ACPClient, params: dict[str, Any], remaining: float
) -> dict[str, Any]:
    response = client.send_request("session/new", params, timeout=max(1.0, remaining))
    response.raise_for_error()
    session = response.result or {}
    if not session.get("sessionId"):
        raise ACPError("session/new response missing sessionId")
    return session


def _sign_in_needed(error: ACPError, init_result: dict[str, Any]) -> dict[str, Any]:
    needed: dict[str, Any] = {"auth_required": True}
    for method in init_result.get("authMethods") or []:
        command = _terminal_sign_in(method)
        if command:
            needed["auth_command"] = command
            break
    message = re.sub(
        r"^(ACP Error -?\d+: )?(Authentication required\b[.:]?\s*)?",
        "",
        str(error),
        flags=re.IGNORECASE,
    )
    if message:
        needed["auth_message"] = message
    return needed


def _terminal_sign_in(method: Any) -> Optional[str]:
    """The command of an ACP auth method that is done in a terminal.

    Read from ``_meta["terminal-auth"]``: the ``args`` of the method itself are
    for the ACP command, not for the CLI a user would type.
    """
    meta = method.get("_meta") if isinstance(method, dict) else None
    terminal = meta.get("terminal-auth") if isinstance(meta, dict) else None
    if not isinstance(terminal, dict):
        return None
    command, args = terminal.get("command"), terminal.get("args") or []
    if not isinstance(command, str) or not command or not isinstance(args, list):
        return None
    name = Path(command).name
    return " ".join([name if shutil.which(name) else command, *map(str, args)])


def _explain_failure(message: str, client: ACPClient, stderr_tail: deque[str]) -> str:
    """Attach the exit code and the last meaningful stderr line: that is where
    the real reason usually is ("command not found: acp", "run `x login`")."""
    parts = [message]
    process = client.process
    if (
        process is not None
        and process.poll() is not None
        and "exited with code" not in message
    ):
        parts.append(f"(process exited with code {process.returncode})")
    # Agents that dump JSON to stderr end on a bare `}`; walk back to a line
    # that says something.
    for line in reversed(stderr_tail):
        if sum(ch.isalnum() for ch in line) >= 3:
            parts.append(f"stderr: {line.strip()}")
            break
    return " ".join(parts)


def config_path() -> Path:
    from vicoa.cli import get_user_config_path

    return Path(get_user_config_path())


__all__ = [
    "DEFAULT_PROBE_TIMEOUT_SECONDS",
    "ProviderChecks",
    "config_path",
    "provider_add",
    "provider_config_from_request",
    "provider_list",
    "provider_probe",
    "provider_remove",
    "provider_set_enabled",
]
