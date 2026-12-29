"""Ask an agent CLI which models it offers, and put the answer in one shape.

Each supported agent has a way to list its models without starting a
conversation, spending tokens or saving a session:

=============  ==============================================================
claude         stream-json ``list_models`` control request (``initialize``
               carries the same list on CLIs that predate it)
codex          ``codex app-server``: ``model/list``
pi, omp        ``--mode rpc --no-session``: ``get_available_models``
antigravity    ``agy models`` (through the wrapper's on-disk cache)
opencode       ``opencode models --verbose``
=============  ==============================================================

The ``*_entries`` functions turn each answer into the entries described in
``protocol/agent_models.py``. They are pure, so a session wrapper that already
holds the same answer (Claude's ``initialize``, Codex's ``model/list``) reports
exactly what a probe would, and the two sources never disagree about a model.
The ``probe_*`` functions run the CLI; the daemon decides when
(``vicoa/rpc/agent_models.py``).
"""

from __future__ import annotations

import itertools
import json
import logging
import queue
import re
import subprocess
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Mapping, Optional, Sequence

from integrations.headless.codex.permission_modes import CodexPermissions

logger = logging.getLogger(__name__)

#: The listings answer in well under a second; omp starts on Bun and takes about two.
DEFAULT_PROBE_TIMEOUT_SECONDS = 20.0

#: With no network ``opencode models --refresh`` hangs for over a minute; with
#: one it takes a second or two.
OPENCODE_REFRESH_TIMEOUT_SECONDS = 10.0

_EXIT_GRACE_SECONDS = 3.0

_DATED_ID = re.compile(r"^(?P<base>.+)-\d{8}$")

_FAMILY_ALIAS = re.compile(r"^[a-z]+$")
_ID_TOKEN_SPLIT = re.compile(r"[^a-z0-9]+")


# ---------------------------------------------------------------------------
# Claude
# ---------------------------------------------------------------------------


def _version_in(model_id: str) -> tuple[int, ...]:
    dated = _DATED_ID.match(model_id)
    undated = dated.group("base") if dated else model_id
    return tuple(
        int(token)
        for token in _ID_TOKEN_SPLIT.split(undated.lower())
        if token.isdigit()
    )


def _group_by_family(
    entries: list[dict[str, Any]], aliases: Mapping[str, str]
) -> list[dict[str, Any]]:
    """``entries`` with each family's models together, newest first.

    The families are the CLI's own aliases (``opus`` -> ``claude-opus-5-5``),
    so a new family groups itself with nothing to update here. A model belongs
    to the first family whose name is a word of its id (``claude-opus-4-8``),
    and within it goes by the version in its id rather than the CLI's order:
    the CLI lists a model it learned of after its build (Opus 5.6 on Claude
    Code 2.1.353) last and keeps its alias on the previous one. Families keep
    the CLI's order, and a model of no family keeps its place.
    """
    families = [
        name
        for name, model_id in aliases.items()
        if name != "default" and name != model_id and _FAMILY_ALIAS.match(name)
    ]
    if not families:
        return entries

    def family_of(entry: Mapping[str, Any]) -> Optional[str]:
        words = set(_ID_TOKEN_SPLIT.split(str(entry["id"]).lower()))
        for name in families:
            if aliases[name] == entry["id"] or name in words:
                return name
        return None

    groups: dict[str, list[dict[str, Any]]] = {}
    for entry in entries:
        name = family_of(entry)
        groups.setdefault(
            f"family:{name}" if name else f"model:{entry['id']}", []
        ).append(entry)
    ordered: list[dict[str, Any]] = []
    for key, members in groups.items():
        if key.startswith("family:"):
            members = sorted(
                members, key=lambda e: _version_in(str(e["id"])), reverse=True
            )
        ordered.extend(members)
    return ordered


def claude_entries(
    raw_models: object,
    *,
    catalog_models: Sequence[Mapping[str, Any]] = (),
    custom_ids: Iterable[str] = (),
) -> list[dict[str, Any]]:
    """Claude's ``list_models`` answer as model entries.

    The CLI lists aliases (``opus``, ``sonnet``...) that point at the newest
    model of each family, then pinned older versions flagged ``overflow``.
    Vicoa shows and stores concrete ids, so each alias becomes the model it
    resolves to, under the alias's display name; ``default`` only marks which
    model is the CLI's own default. A dated id the catalog knows undated
    (``claude-haiku-4-5-20251001``) keeps the catalog's id, so saved
    selections still match. Each family's models are listed together, newest
    first (``_group_by_family``), rather than the newest of every family and
    then all the older ones.

    ``catalog_models`` supplies what the CLI does not report: the ``[1m]``
    variants of the models that run at 200k by default. ``custom_ids`` are the
    machine's own configured models (settings.json, ``ANTHROPIC_*_MODEL``); one
    that is an alias the CLI listed (``"model": "opus"``) is already there.

    A CLI that reports effort support at all leaves the field out for a model
    without it, so such a model gets ``efforts: []`` (no effort setting) rather
    than none (unknown).
    """
    if not isinstance(raw_models, list):
        return []
    catalog_ids = [str(m.get("id")) for m in catalog_models if m.get("id")]
    known = set(catalog_ids)
    reports_effort = any(
        isinstance(raw, Mapping) and "supportsEffort" in raw for raw in raw_models
    )

    def canonical(model_id: str) -> str:
        match = _DATED_ID.match(model_id)
        if match and model_id not in known and match.group("base") in known:
            return match.group("base")
        return model_id

    default_id: Optional[str] = None
    entries: list[dict[str, Any]] = []
    by_id: dict[str, dict[str, Any]] = {}
    aliases: dict[str, str] = {}
    for raw in raw_models:
        if not isinstance(raw, Mapping):
            continue
        value = str(raw.get("value") or "").strip()
        resolved = str(raw.get("resolvedModel") or value).strip()
        if not resolved:
            continue
        model_id = canonical(resolved)
        if value:
            aliases[value] = model_id
        if value == "default":
            default_id = model_id
            continue
        if model_id in by_id:
            continue
        entry: dict[str, Any] = {
            "id": model_id,
            "label": str(raw.get("displayName") or model_id),
        }
        levels = raw.get("supportedEffortLevels")
        if raw.get("supportsEffort") and isinstance(levels, list):
            efforts = [str(level) for level in levels if isinstance(level, str)]
            if raw.get("supportsThinkingOff"):
                efforts.append("off")
            entry["efforts"] = efforts
        elif reports_effort and not raw.get("supportsEffort"):
            entry["efforts"] = []
        if raw.get("overflow"):
            entry["more"] = True
        by_id[model_id] = entry
        entries.append(entry)
    if default_id and default_id in by_id:
        by_id[default_id]["is_default"] = True
    entries = _group_by_family(entries, aliases)

    with_variants: list[dict[str, Any]] = []
    for entry in entries:
        with_variants.append(entry)
        variant_id = f"{entry['id']}[1m]"
        if variant_id in known:
            variant = {k: v for k, v in entry.items() if k != "is_default"}
            variant["id"] = variant_id
            catalog_label = next(
                (m.get("label") for m in catalog_models if m.get("id") == variant_id),
                None,
            )
            variant["label"] = str(catalog_label or f"{entry['label']} 1M")
            with_variants.append(variant)
    seen = {e["id"] for e in with_variants}
    for custom in custom_ids:
        model_id = canonical(aliases.get(custom, custom)) if custom else ""
        if model_id and model_id not in seen:
            with_variants.append({"id": model_id, "label": model_id})
            seen.add(model_id)
    return with_variants


# ---------------------------------------------------------------------------
# Codex
# ---------------------------------------------------------------------------


def codex_entries(raw_models: object) -> list[dict[str, Any]]:
    """Codex's ``model/list`` data as model entries, in the CLI's order with
    the models its own picker hides flagged and moved to the end."""
    if not isinstance(raw_models, list):
        return []
    entries: list[dict[str, Any]] = []
    for raw in raw_models:
        if not isinstance(raw, Mapping):
            continue
        model_id = str(raw.get("id") or raw.get("model") or "").strip()
        if not model_id:
            continue
        entry: dict[str, Any] = {
            "id": model_id,
            "label": str(raw.get("displayName") or model_id),
        }
        supported = raw.get("supportedReasoningEfforts")
        if isinstance(supported, list):
            entry["efforts"] = [
                str(e.get("reasoningEffort"))
                for e in supported
                if isinstance(e, Mapping) and e.get("reasoningEffort")
            ]
        if raw.get("defaultReasoningEffort"):
            entry["default_effort"] = str(raw["defaultReasoningEffort"])
        if raw.get("isDefault"):
            entry["is_default"] = True
        if raw.get("hidden"):
            entry["hidden"] = True
            entry["more"] = True
        entries.append(entry)
    return sorted(entries, key=lambda e: bool(e.get("hidden")))


# ---------------------------------------------------------------------------
# Pi / omp
# ---------------------------------------------------------------------------

#: Pi's thinking levels in order. `xhigh` and `max` only exist on models whose
#: ``thinkingLevelMap`` names them; any level mapped to ``null`` is unsupported.
_PI_LEVELS = ("off", "minimal", "low", "medium", "high", "xhigh", "max")
_PI_OPT_IN_LEVELS = frozenset({"xhigh", "max"})


def pi_family_entries(
    raw_models: object, *, accepted_levels: Iterable[str] = _PI_LEVELS
) -> list[dict[str, Any]]:
    """``get_available_models`` (pi or omp) as model entries.

    Ids are ``provider/id``, the key ``set_model`` needs. The label is the
    model's name alone: clients print the qualified id beside it, so adding
    the provider would show it twice. Efforts come from
    omp's ``thinking.efforts`` when present, else from pi's
    ``thinkingLevelMap``; a model with ``reasoning: false`` has none. Levels
    the launcher would drop (``accepted_levels``) are left out, and so is
    omp's ``auto``, which is a session setting rather than a model's.
    """
    if not isinstance(raw_models, list):
        return []
    accepted = set(accepted_levels) - {"auto"}
    entries: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in raw_models:
        if not isinstance(raw, Mapping):
            continue
        model_id = str(raw.get("id") or "").strip()
        if not model_id:
            continue
        provider = str(raw.get("provider") or "").strip()
        qualified = f"{provider}/{model_id}" if provider else model_id
        if qualified in seen:
            continue
        seen.add(qualified)
        entry: dict[str, Any] = {
            "id": qualified,
            "label": str(raw.get("name") or model_id),
        }
        efforts = _pi_family_efforts(raw)
        if efforts is not None:
            entry["efforts"] = [e for e in efforts if e in accepted]
        thinking = raw.get("thinking")
        if isinstance(thinking, Mapping) and isinstance(
            thinking.get("defaultLevel"), str
        ):
            entry["default_effort"] = thinking["defaultLevel"]
        entries.append(entry)
    return entries


def _pi_family_efforts(raw: Mapping[str, Any]) -> Optional[list[str]]:
    if raw.get("reasoning") is False:
        return []
    thinking = raw.get("thinking")
    if isinstance(thinking, Mapping):
        listed = thinking.get("efforts")
        if isinstance(listed, list) and listed:
            return [str(e) for e in listed if isinstance(e, str)]
    if raw.get("reasoning") is not True:
        return None
    level_map = raw.get("thinkingLevelMap")
    level_map = level_map if isinstance(level_map, Mapping) else {}
    out: list[str] = []
    for level in _PI_LEVELS:
        if level in level_map and level_map[level] is None:
            continue
        if level in _PI_OPT_IN_LEVELS and level not in level_map:
            continue
        out.append(level)
    return out


# ---------------------------------------------------------------------------
# Antigravity
# ---------------------------------------------------------------------------

_AGY_EFFORT_SUFFIX = re.compile(
    r"^(?P<family>.+)-(?P<effort>none|minimal|low|medium|high|xhigh|max)$"
)
_TRAILING_PARENS = re.compile(r"\s*\([^()]*\)\s*$")


def antigravity_entries(
    models: object, *, default_id: Optional[str] = None
) -> list[dict[str, Any]]:
    """``agy models`` rows, annotated with the effort each id carries.

    Every Gemini id ends in its effort (``gemini-4-hydrogen-high``), and agy
    takes no separate effort for them, so the id stays what is stored and
    sent; ``family`` / ``effort`` only let a client show one model with an
    effort picker. Ids without an effort suffix (agy's Claude models) are
    left as they are.
    """
    if not isinstance(models, list):
        return []
    entries: list[dict[str, Any]] = []
    for raw in models:
        if not isinstance(raw, Mapping) or not raw.get("id"):
            continue
        model_id = str(raw["id"])
        label = str(raw.get("label") or model_id)
        entry: dict[str, Any] = {"id": model_id, "label": label}
        match = _AGY_EFFORT_SUFFIX.match(model_id)
        if match:
            entry["family"] = match.group("family")
            entry["family_label"] = _TRAILING_PARENS.sub("", label) or match.group(
                "family"
            )
            entry["effort"] = match.group("effort")
        if default_id and model_id == default_id:
            entry["is_default"] = True
        entries.append(entry)
    return entries


# ---------------------------------------------------------------------------
# OpenCode
# ---------------------------------------------------------------------------


def opencode_entries(text: Optional[str]) -> list[dict[str, Any]]:
    """``opencode models --verbose`` output as model entries.

    The output is ``provider/model`` on a line, then that model's JSON. Its
    ``variants`` are the efforts OpenCode applies to the model (``default``
    means "no variant", which is what not choosing one already does). A plain
    ``opencode models`` listing (ids only) parses too, without efforts.
    """
    entries: list[dict[str, Any]] = []
    if not text:
        return entries
    decoder = json.JSONDecoder()
    seen: set[str] = set()
    position = 0
    length = len(text)
    while position < length:
        newline = text.find("\n", position)
        line_end = length if newline == -1 else newline
        header = text[position:line_end].strip()
        position = line_end + 1
        if not header or header.startswith(("{", "}", "[", "]", '"')):
            continue
        cursor = position
        while cursor < length and text[cursor] in " \t\r\n":
            cursor += 1
        details: Mapping[str, Any] = {}
        if cursor < length and text[cursor] == "{":
            try:
                parsed, end = decoder.raw_decode(text, cursor)
            except ValueError:
                parsed, end = None, cursor
            if isinstance(parsed, dict):
                details = parsed
                position = end
        if "/" not in header or " " in header or header in seen:
            continue
        seen.add(header)
        entry: dict[str, Any] = {
            "id": header,
            "label": str(details.get("name") or header),
        }
        variants = details.get("variants")
        if isinstance(variants, Mapping):
            entry["efforts"] = [str(v) for v in variants if v != "default"]
        entries.append(entry)
    return entries


# ---------------------------------------------------------------------------
# Running the CLIs
# ---------------------------------------------------------------------------


class ProbeError(RuntimeError):
    """The CLI could not be asked, or did not answer in time."""


class JsonLineProcess:
    """A child process spoken to in newline-delimited JSON, with a deadline.

    stdout is read on a thread so a silent CLI can't hang the caller past
    its timeout on any platform; the child is always killed on exit.
    """

    def __init__(
        self,
        argv: Sequence[str],
        *,
        env: Mapping[str, str],
        cwd: Optional[str],
        timeout: float,
        creationflags: int = 0,
    ) -> None:
        self._deadline = time.monotonic() + timeout
        self._lines: queue.Queue[Optional[str]] = queue.Queue()
        try:
            self._process = subprocess.Popen(
                list(argv),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                env=dict(env),
                cwd=cwd,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=creationflags,
            )
        except OSError as exc:
            raise ProbeError(f"could not start {argv[0]}: {exc}") from exc
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self) -> None:
        stdout = self._process.stdout
        if stdout is None:
            self._lines.put(None)
            return
        for line in stdout:
            self._lines.put(line)
        self._lines.put(None)

    def send(self, message: Mapping[str, Any]) -> None:
        stdin = self._process.stdin
        if stdin is None:
            raise ProbeError("child has no stdin")
        try:
            stdin.write(json.dumps(message) + "\n")
            stdin.flush()
        except OSError as exc:
            raise ProbeError(f"child closed its input: {exc}") from exc

    def wait_for(self, match: Callable[[dict[str, Any]], bool]) -> dict[str, Any]:
        """The first JSON object on stdout ``match`` accepts."""
        while True:
            remaining = self._deadline - time.monotonic()
            if remaining <= 0:
                raise ProbeError("timed out")
            try:
                line = self._lines.get(timeout=remaining)
            except queue.Empty as exc:
                raise ProbeError("timed out") from exc
            if line is None:
                raise ProbeError("exited before answering")
            try:
                message = json.loads(line)
            except ValueError:
                continue  # banner or log line
            if isinstance(message, dict) and match(message):
                return message

    def close(self) -> None:
        """End the child the way it expects: input closed, then a signal.

        Killing it outright is the last resort. pi and omp hold a lock on their
        auth file while they run; a killed one leaves it behind, and the next
        pi (a session the user starts, say) waits up to 30s for it to go stale.
        Every CLI probed here exits by itself once its input closes.
        """
        stdin = self._process.stdin
        if stdin is not None:
            try:
                stdin.close()
            except OSError:
                logger.debug("model probe: child's input already closed")
        for stop, grace in (
            (None, _EXIT_GRACE_SECONDS),
            (self._process.terminate, _EXIT_GRACE_SECONDS),
            (self._process.kill, 5.0),
        ):
            if stop is not None:
                try:
                    stop()
                except OSError:
                    return  # already gone
            try:
                self._process.wait(timeout=grace)
                return
            except subprocess.TimeoutExpired:
                continue
        logger.debug("model probe: child did not exit after kill")

    def __enter__(self) -> "JsonLineProcess":
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()


def probe_claude(
    binary: str,
    *,
    env: Mapping[str, str],
    cwd: Optional[str] = None,
    timeout: float = DEFAULT_PROBE_TIMEOUT_SECONDS,
) -> list[Any]:
    """Claude's raw model list. No prompt is sent, so nothing reaches the API.

    Sessions aren't saved, MCP servers aren't started and hooks don't run:
    the probe must not look like a session to anything watching for one.
    """
    argv = [
        binary,
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--settings",
        json.dumps({"disableAllHooks": True}),
    ]
    with JsonLineProcess(argv, env=env, cwd=cwd, timeout=timeout) as child:
        for request_id, subtype in (("models", "list_models"), ("init", "initialize")):
            child.send(
                {
                    "type": "control_request",
                    "request_id": request_id,
                    "request": {"subtype": subtype},
                }
            )
            reply = child.wait_for(
                lambda m, rid=request_id: m.get("type") == "control_response"
                and (m.get("response") or {}).get("request_id") == rid
            )
            response = reply.get("response") or {}
            body = response.get("response") or {}
            models = body.get("models") if isinstance(body, dict) else None
            if response.get("subtype") == "success" and isinstance(models, list):
                return models
    raise ProbeError("no model list in the answer")


@dataclass(frozen=True)
class CodexProbe:
    #: Raw ``model/list`` data, hidden models included.
    models: list[Any]
    permissions: CodexPermissions


def probe_codex(
    binary: str,
    *,
    env: Mapping[str, str],
    cwd: Optional[str] = None,
    timeout: float = DEFAULT_PROBE_TIMEOUT_SECONDS,
) -> CodexProbe:
    with JsonLineProcess(
        [binary, "app-server"], env=env, cwd=cwd, timeout=timeout
    ) as child:
        child.send(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": {"name": "vicoa", "version": "0"},
                    # `permissionProfile/list` needs it.
                    "capabilities": {"experimentalApi": True},
                },
            }
        )
        reply = child.wait_for(lambda m: m.get("id") == 1)
        if "error" in reply:
            raise ProbeError(f"initialize failed: {reply['error']}")
        child.send({"jsonrpc": "2.0", "method": "initialized"})
        request_ids = itertools.count(2)

        def ask(method: str, params: dict[str, Any]) -> dict[str, Any]:
            request_id = next(request_ids)
            child.send(
                {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "method": method,
                    "params": params,
                }
            )
            return child.wait_for(lambda m: m.get("id") == request_id)

        models: list[Any] = []
        cursor: Optional[str] = None
        for _ in range(20):  # bounded pagination guard
            params: dict[str, Any] = {"includeHidden": True}
            if cursor:
                params["cursor"] = cursor
            reply = ask("model/list", params)
            if "error" in reply:
                raise ProbeError(f"model/list failed: {reply['error']}")
            result = reply.get("result") or {}
            models.extend(result.get("data") or [])
            cursor = result.get("nextCursor")
            if not cursor:
                break

        # An error here is a Codex too old for the call.
        config = ask("config/read", {}).get("result") or {}
        requirements = ask("configRequirements/read", {}).get("result") or {}
        profiles = ask("permissionProfile/list", {}).get("result") or {}
        permissions = CodexPermissions(
            profiles=profiles.get("data"),
            config=config.get("config") or {},
            requirements=requirements.get("requirements") or {},
        )
        return CodexProbe(models, permissions)


def probe_pi_family(
    binary: str,
    *,
    env: Mapping[str, str],
    cwd: Optional[str] = None,
    timeout: float = DEFAULT_PROBE_TIMEOUT_SECONDS,
) -> list[Any]:
    """pi's or omp's raw ``get_available_models`` list, without saving a session."""
    with JsonLineProcess(
        [binary, "--mode", "rpc", "--no-session"], env=env, cwd=cwd, timeout=timeout
    ) as child:
        child.send({"id": "vicoa-models", "type": "get_available_models"})
        reply = child.wait_for(lambda m: m.get("id") == "vicoa-models")
        if reply.get("success") is False:
            raise ProbeError(f"get_available_models failed: {reply.get('error')}")
        data = reply.get("data")
        models = data.get("models") if isinstance(data, dict) else data
        if not isinstance(models, list):
            raise ProbeError("no model list in the answer")
        return models


def refresh_opencode_models(
    binary: str,
    *,
    env: Mapping[str, str],
    cwd: Optional[str] = None,
    timeout: float = OPENCODE_REFRESH_TIMEOUT_SECONDS,
) -> bool:
    """Have OpenCode download its model list into its cache; False if it couldn't.

    A CLI that has never run lists the models built into its release, and the
    free ones among them may have been withdrawn since.
    """
    try:
        completed = subprocess.run(
            [binary, "models", "--refresh"],
            env=dict(env),
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        logger.info("opencode models --refresh failed: %s", exc)
        return False
    return completed.returncode == 0


def probe_opencode(
    binary: str,
    *,
    env: Mapping[str, str],
    cwd: Optional[str] = None,
    timeout: float = DEFAULT_PROBE_TIMEOUT_SECONDS,
) -> str:
    """``opencode models --verbose`` output (local config and models.dev cache)."""
    try:
        completed = subprocess.run(
            [binary, "models", "--verbose"],
            env=dict(env),
            cwd=cwd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ProbeError(f"opencode models failed: {exc}") from exc
    if completed.returncode != 0:
        raise ProbeError(f"opencode models exited {completed.returncode}")
    return completed.stdout
