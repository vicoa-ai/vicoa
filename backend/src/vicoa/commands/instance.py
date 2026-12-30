"""``vicoa session`` — start, list, and inspect your agent sessions.

Unlike ``vicoa ls`` (which enumerates agent processes *running on this
machine*), these commands read the backend, so they cover every session the
user owns — across machines, cloud/mobile-started, and finished ones — and can
print a session's full message transcript.

``vicoa session start`` is the terminal equivalent of the desktop/web "New
Session" composer: it picks a machine, directory, agent and model/config, then
POSTs a spawn-request that the target machine's daemon claims and launches —
the exact same spawn path the apps drive, just triggered over REST instead of
the WebSocket ``spawn-session`` RPC. The machine's ``vicoa daemon`` must be
running/connected for the request to be picked up.

Talks to the agent-facing server with the same Bearer API key as every other
``vicoa`` command, hitting the ``/api/v1/agent-instances`` and
``/api/v1/machines`` endpoints. Human-readable output by default; ``--json`` on
every subcommand for agents (or scripts) that want to parse it.
"""

from __future__ import annotations

import json as _json
import os
import re
import sys
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Optional
from uuid import UUID

from protocol.agent_models import is_valid_effort_id
from protocol.self_archive import (
    SELF_ARCHIVE,
    SELF_ARCHIVE_AFTER_TURN,
)
from protocol.started_sessions import (
    ARCHIVE_STARTED_PARAM,
    STARTED_BY_SESSION_ID,
    WORKTREE,
)
from vicoa.commands._api import RequestError, request, resolve_api_key
from vicoa.utils import get_project_path

# At 500, one backend page pulls most transcripts in a single round-trip.
# Mirrors the server's ``le=500`` cap.
_MSG_PAGE = 500


# ---------------------------------------------------------------------------
# Formatting helpers
# ---------------------------------------------------------------------------

_AGENT_W = 12  # fits "Claude Code" / "OpenCode" without truncating to "Claude …"
_MODEL_W = 18
_NAME_W = 24
_PROJECT_W = 18
_ID_W = 36  # a full UUID


def _fit(s: str, width: int) -> str:
    s = s or ""
    return s if len(s) <= width else s[: width - 1] + "…"


def _or_dash(value: Optional[str]) -> str:
    return str(value) if value else "—"


def _model_of(item: dict) -> str:
    """Model slug from the already-fetched ``session_config`` (no extra call)."""
    sc = item.get("session_config")
    if isinstance(sc, dict) and sc.get("model"):
        return str(sc["model"])
    return "—"


def _basename(path: Optional[str]) -> str:
    if not path:
        return "—"
    # Last path segment, tolerant of both separators; falls back to the whole
    # string (e.g. a git URL) when there is no separator.
    tail = path.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]
    return _fit(tail or path, _PROJECT_W)


# In-band control tokens the dashboards append to messages, e.g.
# `Stop current task. {"type":"control","setting":"interrupt"}` or a bare
# persist-only summary blob. Mirrors vicoa-web/lib/control-messages.ts so the
# CLI hides exactly what the web does.
_CONTROL_RE = re.compile(r'\{\s*"type"\s*:\s*"control"[^}]*\}', re.IGNORECASE)
# Tool-use messages render as `🔧 Using tool: <name>[ - detail]` with any
# payload (diff, file body, command output) on the following lines. See
# integrations/cli_wrappers/.../format_utils.py and headless/format_tools.py.
_TOOL_RE = re.compile(r"^\s*(?:🔧\s*)?Using tool:", re.IGNORECASE)


def _is_control_envelope(content: str) -> bool:
    """True only when ``content`` *is* a control directive, not prose quoting one.

    From the first control token to the end there must be nothing but control
    tokens and whitespace — so a real message that merely pastes control JSON
    stays visible. Matches the web's ``isControlEnvelope``.
    """
    if not content:
        return False
    match = _CONTROL_RE.search(content)
    if not match:
        return False
    residue = _CONTROL_RE.sub("", content[match.start() :])
    return residue.strip() == ""


def _split_tool_use(content: str) -> tuple[Optional[str], str]:
    """Split a tool-use message into (header line, payload).

    Returns ``(None, "")`` when ``content`` isn't a tool-use message. The header
    (``Using tool: X``) is always shown; the payload is gated behind
    ``--tool-content``. AskUserQuestion and friends have an empty payload.
    """
    lines = (content or "").splitlines()
    if lines and _TOOL_RE.match(lines[0]):
        return lines[0].rstrip(), "\n".join(lines[1:]).strip("\n")
    return None, ""


def _ask_user_question_lines(aq: dict) -> list[str]:
    """Format an AskUserQuestion's questions/options for the transcript.

    AskUserQuestion carries its real content in
    ``message_metadata["ask_user_question"]`` (the message body is just the
    ``Using tool`` header), so it would otherwise render blank. Shape is shared
    across wrappers: ``{questions: [{question, header, options:[{label,
    description, preview?}], multi_select}]}``.
    """
    out: list[str] = []
    for q in aq.get("questions", []) if isinstance(aq, dict) else []:
        question = (q.get("question") or "").strip()
        header = (q.get("header") or "").strip()
        suffix = f"  ({header})" if header else ""
        if q.get("multi_select") or q.get("multiSelect"):
            suffix += "  [select multiple]"
        out.append(f"❓ {question}{suffix}" if question else f"❓{suffix}")
        for opt in q.get("options") or []:
            label = (opt.get("label") or "").strip()
            desc = (opt.get("description") or "").strip()
            out.append(f"   • {label} — {desc}" if desc else f"   • {label}")
            preview = opt.get("preview")
            if isinstance(preview, str) and preview.strip():
                out.extend(f"       {line}".rstrip() for line in preview.splitlines())
    return out


def _local_time(iso: Optional[str]) -> str:
    """Render an ISO-8601 timestamp (the API appends ``Z``) as local ``HH:MM``.

    Best-effort: returns the raw string on any parse failure so the transcript
    never crashes on an unexpected format.
    """
    if not iso:
        return "—"
    from datetime import datetime

    try:
        cleaned = iso.replace("Z", "+00:00")
        dt = datetime.fromisoformat(cleaned)
        return dt.astimezone().strftime("%Y-%m-%d %H:%M")
    except (ValueError, TypeError):
        return iso


_RESET_W = 16  # matches _local_time's "YYYY-MM-DD HH:MM"


def _print_instance_table(items: list[dict], total: Optional[int]) -> None:
    if not items:
        print("No sessions found.")
        return
    # Only surface the RESET column when it carries information — a plain
    # `session ls` shouldn't widen for a field that's empty on every row.
    show_reset = any(it.get("rate_limited") for it in items)
    # The id is the full UUID — the one form every command and API takes — and
    # sits last, so the columns a person reads stay put when a row wraps.
    header = (
        f"{'AGENT':<{_AGENT_W}} {'MODEL':<{_MODEL_W}} {'STATUS':<12} "
        f"{'NAME':<{_NAME_W}} {'PROJECT':<{_PROJECT_W}} {'STARTED':<19}"
    )
    if show_reset:
        header += f"  {'RESET':<{_RESET_W}}"
    header += f"  {'ID':<{_ID_W}}"
    print(header)
    print("-" * len(header))
    for it in items:
        line = (
            f"{_fit(str(it.get('agent_type_name') or '—'), _AGENT_W):<{_AGENT_W}} "
            f"{_fit(_model_of(it), _MODEL_W):<{_MODEL_W}} "
            f"{str(it.get('status') or ''):<12} "
            f"{_fit(it.get('name') or '—', _NAME_W):<{_NAME_W}} "
            f"{_basename(it.get('project')):<{_PROJECT_W}} "
            f"{_local_time(it.get('started_at')):<19}"
        )
        if show_reset:
            reset = (
                _local_time(it.get("rate_limit_resets_at"))
                if it.get("rate_limited")
                else "—"
            )
            line += f"  {reset:<{_RESET_W}}"
        print(f"{line}  {_or_dash(it.get('id'))}")
    shown = len(items)
    suffix = f" of {total}" if total is not None and total > shown else ""
    print(f"\n{shown} session(s){suffix}.")


def _print_instance_detail(
    header: dict,
    messages: list[dict],
    *,
    timestamps: bool,
    emails: bool,
    control: bool,
    tool_content: bool,
) -> None:
    lines = [
        f"id:          {header.get('agent_instance_id')}",
        f"name:        {header.get('name') or '—'}",
        f"agent:       {header.get('agent_type_name') or '—'}",
        f"status:      {header.get('status')}",
        f"project:     {header.get('project') or '—'}",
        f"home_dir:    {header.get('home_dir') or '—'}",
        f"machine_id:  {header.get('machine_id') or '—'}",
    ]
    session_config = header.get("session_config")
    if isinstance(session_config, dict) and session_config.get("model"):
        lines.append(f"model:       {session_config['model']}")
    print("\n".join(lines))

    print("\n─── transcript " + "─" * 30)
    hidden_control = 0
    hidden_payloads = 0
    shown = 0
    for msg in messages:
        content = msg.get("content") or ""
        if _is_control_envelope(content):
            if not control:
                hidden_control += 1
                continue

        # Header line: LABEL, optionally prefixed by timestamp and suffixed by
        # sender email (user messages) and an awaiting-reply marker.
        sender = str(msg.get("sender_type") or "?").upper()
        parts: list[str] = []
        if timestamps:
            parts.append(f"[{_local_time(msg.get('created_at'))}]")
        if emails and sender == "USER":
            who = msg.get("sender_user_display_name") or msg.get("sender_user_email")
            parts.append(f"{sender} ({who})" if who else sender)
        else:
            parts.append(sender)
        if msg.get("requires_user_input"):
            parts.append("⏳ awaiting reply")
        print(f"\n{' '.join(parts)}")
        shown += 1

        tool_header, payload = _split_tool_use(content)
        if tool_header is not None:
            # Tool name always shows; the payload (diff/file/output) is opt-in.
            print(f"  {tool_header}")
            if payload:
                if tool_content:
                    for line in payload.splitlines():
                        print(f"  {line}")
                else:
                    hidden_payloads += 1
        else:
            for line in content.rstrip().splitlines():
                print(f"  {line}")

        # AskUserQuestion's question/options live in metadata, not the body.
        # Show them by default — they're the point of the message, not noise.
        meta = msg.get("message_metadata")
        aq = meta.get("ask_user_question") if isinstance(meta, dict) else None
        if aq:
            for line in _ask_user_question_lines(aq):
                print(f"    {line}")

    if not shown and not hidden_control:
        print("(no messages)")
    # Surface what was suppressed so a terse default never reads as "complete".
    notes = []
    if hidden_control:
        notes.append(f"{hidden_control} control message(s)")
    if hidden_payloads:
        notes.append(f"{hidden_payloads} tool payload(s)")
    if notes:
        print(
            f"\n({' and '.join(notes)} hidden — "
            "use --control / --tool-content / --full to show)"
        )


# ---------------------------------------------------------------------------
# Id resolution
# ---------------------------------------------------------------------------


def _require_session_id(ref: str) -> str:
    """``ref`` as a session id, which must be the full UUID, or exit 2.

    Short prefixes are not accepted: a prefix is not an identity. One that is
    unique today goes ambiguous as sessions are added, and after a delete it
    can quietly name a different session. Every id the CLI prints is the full
    one, so there is nothing short to copy.
    """
    try:
        return str(UUID(ref))
    except (ValueError, TypeError, AttributeError):
        print(
            f"'{ref}' is not a session id. Pass the full id from `vicoa session ls`.",
            file=sys.stderr,
        )
        sys.exit(2)


def _fetch_transcript(
    args, api_key: str, instance_id: str, limit: int, fetch_all: bool
) -> list[dict]:
    """Fetch a session's messages, oldest-first.

    Without ``--all`` this is the newest ``limit`` messages in one call. With
    ``--all`` it walks the cursor backwards (``before_message_id``) prepending
    each older page until the history is exhausted.
    """
    endpoint = f"/api/v1/agent-instances/{instance_id}/messages"
    if not fetch_all:
        page = request(args, api_key, "GET", endpoint, params={"limit": max(1, limit)})
        return page or []

    collected: list[dict] = []
    before: Optional[str] = None
    while True:
        params: dict[str, Any] = {"limit": _MSG_PAGE}
        if before:
            params["before_message_id"] = before
        page = request(args, api_key, "GET", endpoint, params=params) or []
        if not page:
            break
        collected = page + collected  # page is oldest-first; older page leads
        before = page[0].get("id")
        if len(page) < _MSG_PAGE or not before:
            break
    return collected


# ---------------------------------------------------------------------------
# Subcommand handlers
# ---------------------------------------------------------------------------


# ``--since`` / ``--until`` value forms. Relative ages count back from now;
# a bare date is local midnight (the STARTED column is local time too).
_RELATIVE_AGE_RE = re.compile(r"(\d+)\s*([mhdw])")
_RELATIVE_AGE_UNITS = {"m": "minutes", "h": "hours", "d": "days", "w": "weeks"}
_TIME_BOUND_FORMS = (
    "YYYY-MM-DD, YYYY-MM-DDTHH:MM[:SS][+HH:MM|Z], today, yesterday, "
    "or an age like 30m / 24h / 7d / 2w"
)


def _parse_time_bound(
    raw: str, *, exclusive_end: bool = False, now: Optional[datetime] = None
) -> datetime:
    """Turn a ``--since`` / ``--until`` value into an aware UTC datetime.

    Accepts an ISO date or datetime, ``today`` / ``yesterday``, or a relative
    age (``30m``, ``24h``, ``7d``, ``2w``) counted back from now. A bare date
    (and today/yesterday) means local midnight; with ``exclusive_end`` it means
    the *following* midnight, so ``--until 2026-09-20`` keeps everything
    started on the 20th — the server treats ``until`` as exclusive. A naive
    datetime is local time, matching the STARTED column; an offset or ``Z`` is
    honoured. Raises ``ValueError`` with the accepted forms on anything else.
    """
    text = (raw or "").strip()
    local_now = (now or datetime.now()).astimezone()

    m = _RELATIVE_AGE_RE.fullmatch(text)
    if m:
        delta = timedelta(**{_RELATIVE_AGE_UNITS[m.group(2)]: int(m.group(1))})
        return (local_now - delta).astimezone(timezone.utc)

    day: Optional[date] = None
    if text.lower() == "today":
        day = local_now.date()
    elif text.lower() == "yesterday":
        day = local_now.date() - timedelta(days=1)
    else:
        try:
            day = date.fromisoformat(text)
        except ValueError:
            day = None
    if day is not None:
        if exclusive_end:
            day += timedelta(days=1)
        return datetime.combine(day, time.min).astimezone().astimezone(timezone.utc)

    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(
            f"unrecognised time {raw!r}; expected {_TIME_BOUND_FORMS}"
        ) from None
    if dt.tzinfo is None:
        dt = dt.astimezone()  # naive → local, like the table's timestamps
    return dt.astimezone(timezone.utc)


def _cmd_ls(args, api_key: str) -> int:
    if getattr(args, "local", False):
        # Sessions agents keep on this computer, including ones never in Vicoa.
        from vicoa.commands.local_import import cmd_ls_local

        return cmd_ls_local(args, api_key)
    params: dict[str, Any] = {"limit": getattr(args, "limit", 50)}
    offset = getattr(args, "offset", 0) or 0
    if offset:
        params["offset"] = offset
    # Resolve the window before any request so a typo fails fast and offline.
    since_raw = getattr(args, "since", None)
    until_raw = getattr(args, "until", None)
    try:
        since = _parse_time_bound(since_raw) if since_raw else None
        until = _parse_time_bound(until_raw, exclusive_end=True) if until_raw else None
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2
    # ``>=`` on purpose: a window that resolves empty (e.g. --since 09-21
    # --until 09-20, whose end widens to 09-21 midnight) is never intended.
    if since is not None and until is not None and since >= until:
        print("Error: --since must be earlier than --until.", file=sys.stderr)
        return 2
    if since is not None:
        params["since"] = since.isoformat()
    if until is not None:
        params["until"] = until.isoformat()
    started_by = _started_by_filter(args)
    if started_by is not None:
        params["started_by"] = started_by
    if getattr(args, "active", False):
        params["active_only"] = "true"
    if getattr(args, "rate_limited", False):
        params["rate_limited_only"] = "true"
        # When this runs inside an automation-spawned session, tell the server
        # who's asking so it can exclude *this automation's own* sessions from
        # the sweep (no self-continue loop). Absent for a human/manual caller.
        self_id = os.environ.get("VICOA_AGENT_INSTANCE_ID")
        if self_id:
            params["caller_instance_id"] = self_id
    data = request(args, api_key, "GET", "/api/v1/agent-instances", params=params)
    items = data.get("items", []) if isinstance(data, dict) else []
    if (since is not None or until is not None) and isinstance(data, dict):
        items = _apply_window_locally(data, since, until)
    if started_by is not None:
        items = [item for item in items if _started_by(item) == started_by]
        if isinstance(data, dict) and len(items) != len(data.get("items") or []):
            print(
                "This Vicoa server doesn't know --started-by; it was applied "
                "to the page it returned only.",
                file=sys.stderr,
            )
            data["items"] = items
    if getattr(args, "json", False):
        print(_json.dumps(data, indent=2))
    else:
        _print_instance_table(
            items, total=data.get("total") if isinstance(data, dict) else None
        )
    return 0


def _started_by_filter(args) -> Optional[str]:
    ref = getattr(args, "started_by", None)
    if ref is None:
        return None
    if ref != "me":
        return _require_session_id(ref)
    own = _own_session_id()
    if own is None:
        print(
            "--started-by me only works inside a session; pass a session id.",
            file=sys.stderr,
        )
        sys.exit(2)
    return own


def _started_by(item: dict) -> Optional[str]:
    metadata = item.get("instance_metadata")
    return metadata.get(STARTED_BY_SESSION_ID) if isinstance(metadata, dict) else None


def _apply_window_locally(
    data: dict, since: Optional[datetime], until: Optional[datetime]
) -> list[dict]:
    """Re-apply ``[since, until)`` to the fetched page, in case the server didn't.

    A backend older than the ``since``/``until`` params ignores them and
    returns the unfiltered newest page. Filtering that page here keeps the
    output honest (rows are correct, though only within the fetched page); when
    anything is dropped, say so on stderr so the truncated ``total`` isn't
    trusted. On a current server this is a no-op. Mutates ``data`` so ``--json``
    sees the same rows.
    """
    items = data.get("items") or []

    def _inside(it: dict) -> bool:
        raw = it.get("started_at")
        if not raw:
            return True  # never hide a row over a missing timestamp
        try:
            ts = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        except ValueError:
            return True
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=timezone.utc)  # the API's timestamps are UTC
        if since is not None and ts < since:
            return False
        if until is not None and ts >= until:
            return False
        return True

    kept = [it for it in items if _inside(it)]
    if len(kept) != len(items):
        print(
            f"Note: the server ignored --since/--until (older backend); "
            f"filtered {len(kept)} of the {len(items)} fetched locally, "
            f"so 'total' is unfiltered.",
            file=sys.stderr,
        )
        data["items"] = kept
    return kept


def _cmd_get(args, api_key: str) -> int:
    instance_id = _require_session_id(args.session_id)
    header = request(args, api_key, "GET", f"/api/v1/agent-instances/{instance_id}")
    fetch_all = getattr(args, "all_messages", False)
    messages = _fetch_transcript(
        args,
        api_key,
        instance_id,
        limit=getattr(args, "limit", 50),
        fetch_all=fetch_all,
    )
    # Optional sender filter — applied client-side after the fetch, so it narrows
    # both the JSON and the rendered transcript. Note the interaction with
    # --limit below: the limit bounds the *fetch* (all senders), so a filtered
    # page can be much shorter than --limit.
    role = getattr(args, "role", None)
    filtered_out = 0
    if role:
        want = role.upper()
        kept = [m for m in messages if str(m.get("sender_type") or "").upper() == want]
        filtered_out = len(messages) - len(kept)
        messages = kept
    if getattr(args, "json", False):
        print(_json.dumps({"instance": header, "messages": messages}, indent=2))
    else:
        full = getattr(args, "full", False)
        _print_instance_detail(
            header,
            messages,
            timestamps=full or getattr(args, "timestamps", False),
            emails=full or getattr(args, "emails", False),
            control=full or getattr(args, "show_control", False),
            tool_content=full or getattr(args, "tool_content", False),
        )
        # --limit counts all senders before this filter runs, so a default
        # `session get --role user` can hide most of the fetched page. Say so,
        # and point at --all, unless the caller already asked for everything.
        if role and filtered_out and not fetch_all:
            print(
                f"\n(showing {role} messages only; {filtered_out} other-sender "
                "message(s) from this page hidden — --limit counts all senders, "
                "so pass --all for the full history)"
            )
    return 0


def _checkout_label(record: dict) -> str:
    """The name a checkout goes by — its branch, or the directory name when
    detached — matching ``get_worktree_name`` so ``--worktree`` takes exactly
    the label the sidebar shows for that worktree."""
    return record.get("branch") or os.path.basename(os.path.normpath(record["path"]))


def _worktree_move(detail: dict, branch: str, listing: dict) -> dict[str, Any]:
    """PATCH fields that file ``detail``'s session under the checkout of its
    repo with ``branch`` checked out, given ``list_worktrees(...)`` output.

    The main checkout's own branch means "back under the project" (null
    ``worktree_name``); any other match is a linked worktree. A session
    started in a subfolder of the repo (``repo/apps/web``) is filed under the
    same subfolder of the target checkout — the daemon does the same when it
    forks a worktree for a subfolder session. Pure so it can be tested
    without git; raises ``ValueError`` with a message for the user.
    """
    main_path = listing["main_path"]
    worktrees = listing.get("worktrees", [])

    matches: list[tuple[str, Optional[str]]] = []
    if listing.get("main_branch") == branch:
        matches.append((main_path, None))
    for rec in worktrees:
        label = _checkout_label(rec)
        if label != branch:
            continue
        if rec.get("prunable"):
            raise ValueError(
                f"Worktree '{branch}' is registered at {rec['display_path']} but "
                "the directory is gone (git reports it prunable)."
            )
        matches.append((rec["path"], label))
    if not matches:
        names = sorted(_checkout_label(rec) for rec in worktrees)
        listed = ", ".join(names) if names else "(none)"
        main_branch = listing.get("main_branch") or "(detached)"
        raise ValueError(
            f"No checkout of {listing.get('main_display_path', main_path)} has "
            f"'{branch}' checked out. Worktrees: {listed}; main checkout: "
            f"{main_branch}."
        )
    if len(matches) > 1:
        raise ValueError(
            f"'{branch}' is checked out in {len(matches)} places — "
            + ", ".join(get_project_path(path) for path, _ in matches)
            + ". Give the checkouts distinct branches first."
        )
    target_root, worktree_name = matches[0]

    # Carry the session's subfolder across: find which checkout its cwd is
    # in and re-root the relative part onto the target. A cwd outside every
    # checkout (its worktree was removed) lands on the target's root.
    cwd = os.path.realpath(os.path.expanduser(str(detail.get("project") or "")))
    rel = "."
    roots = [main_path] + [rec["path"] for rec in worktrees]
    for root in sorted(roots, key=len, reverse=True):
        real_root = os.path.realpath(root)
        if cwd == real_root or cwd.startswith(real_root + os.sep):
            rel = os.path.relpath(cwd, real_root)
            break
    new_cwd = os.path.normpath(
        os.path.join(target_root, rel) if rel != "." else target_root
    )
    if not os.path.isdir(new_cwd):
        raise ValueError(
            f"{get_project_path(new_cwd)} does not exist — the session's "
            f"subfolder '{rel}' is missing from that checkout."
        )
    return {
        "project": get_project_path(new_cwd),
        "worktree_name": worktree_name,
        "repo_root": get_project_path(main_path),
    }


def _project_folder_on(project: dict, machine_id: Optional[str]) -> str:
    """The folder ``project`` binds on ``machine_id``, for ``--worktree`` to
    look the branch up in. A project has one folder per machine
    (``directories``), and git runs on the session's machine, so a folder
    elsewhere is no use: raises ``ValueError`` when there is none here."""
    for entry in project.get("directories") or []:
        if machine_id and str(entry.get("machine_id") or "") == str(machine_id):
            path = str(entry.get("local_path") or "")
            if path:
                return path
    name = project.get("key") or project.get("name") or project.get("id")
    raise ValueError(
        f"Project {name} has no folder on this session's machine, so "
        "`--worktree` has no repo to look the branch up in. Nothing changed."
    )


def _resolve_worktree_move(
    args,
    api_key: str,
    instance_id: str,
    branch: str,
    *,
    project: Optional[dict] = None,
    raise_on_error: bool = False,
) -> dict[str, Any]:
    """Look the session up, list its repo's checkouts with local git, and
    turn ``--worktree BRANCH`` into PATCH fields (see ``_worktree_move``).

    Git has to run where the session's folders are, so this refuses a
    session the backend files under another machine. The repo is found from
    the ``repo_root`` registration stored on the session (the main checkout,
    even for a worktree session) or, for older rows, its cwd. With
    ``project`` (``session update --project P --worktree B``) it is that
    project's folder on the session's machine instead, so a session started
    in one repo can be moved to a worktree of another.
    ``raise_on_error`` turns a refused lookup into ``RequestError``.
    """
    from vicoa.rpc.worktree_ops import list_worktrees

    detail = request(
        args,
        api_key,
        "GET",
        f"/api/v1/agent-instances/{instance_id}",
        raise_on_error=raise_on_error,
    )
    local_machine = _local_machine_id(args)
    remote_machine = detail.get("machine_id")
    if local_machine and remote_machine and local_machine != remote_machine:
        raise ValueError(
            "This session lives on another machine; run `vicoa session update "
            "--worktree` there (git has to resolve the worktree locally)."
        )

    if project is not None:
        repo_hint = _project_folder_on(project, remote_machine or local_machine)
    else:
        metadata = detail.get("instance_metadata") or {}
        folder = str(detail.get("project") or "")
        repo_hint = str(metadata.get("repo_root") or folder)
    if not repo_hint:
        raise ValueError("This session has no folder recorded; nothing to move.")
    repo_dir = os.path.expanduser(repo_hint)
    if not os.path.isdir(repo_dir):
        raise ValueError(
            f"{repo_hint} does not exist on this machine — is this the session's "
            "machine?"
        )
    listing = list_worktrees(repo_dir)
    if "error" in listing:
        raise ValueError(f"{repo_hint} is not a git checkout; nothing to move.")
    return _worktree_move(detail, branch, listing)


def _cmd_update(args, api_key: str) -> int:
    """Rename a session, (un)link its task, move it to a worktree, or file it
    under another project via the instance PATCH.

    Mirrors the web: ``--title`` renames (``name``) and ``--task`` /
    ``--unlink-task`` stamp or clear ``task_id`` — which drives the linked
    task's status from the session's status server-side, so linking a
    running session flips its task to in_progress. ``--worktree BRANCH``
    re-files the session under the checkout with that branch (resolved with
    local git — see ``_resolve_worktree_move``); the agent itself keeps
    running where it is, only the folder the session is filed under changes.
    ``--project`` sets ``project_id`` (the app's "Project" menu on a session):
    alone, only the grouping changes, not the folder. With ``--worktree`` the
    branch is looked up in that project's folder instead of the session's own
    repo, and the two apply together or not at all.
    """
    if getattr(args, "task", None) and getattr(args, "unlink_task", False):
        print("Pass either --task or --unlink-task, not both.", file=sys.stderr)
        return 2

    body: dict[str, Any] = {}
    if getattr(args, "title", None) is not None:
        body["name"] = args.title
    if getattr(args, "task", None):
        body["task_id"] = args.task
    elif getattr(args, "unlink_task", False):
        body["task_id"] = None
    worktree = getattr(args, "worktree", None)
    project_ref = getattr(args, "project", None)

    if not body and not worktree and not project_ref:
        print(
            "Nothing to update — pass --title, --task, --unlink-task, "
            "--worktree, or --project.",
            file=sys.stderr,
        )
        return 2

    instance_id = _require_session_id(args.session_id)
    project_label: str | None = None
    project: Optional[dict] = None
    if project_ref:
        # Deferred like the other cross-command imports here.
        from vicoa.commands.project import NO_PROJECT, find_project

        if project_ref.strip().lower() == NO_PROJECT:
            body["project_id"] = None
        else:
            project = find_project(args, api_key, project_ref)
            body["project_id"] = str(project["id"])
            project_label = str(project.get("name") or project["id"])
    if worktree:
        try:
            body.update(
                _resolve_worktree_move(
                    args, api_key, instance_id, worktree, project=project
                )
            )
        except ValueError as exc:
            print(str(exc), file=sys.stderr)
            return 1
    updated = request(
        args,
        api_key,
        "PATCH",
        f"/api/v1/agent-instances/{instance_id}",
        json=body,
    )
    if "project" in body and (
        not isinstance(updated, dict) or updated.get("project") != body["project"]
    ):
        # A server that predates the folder fields ignores them (unknown
        # request keys are dropped, not rejected) and answers 200 with the
        # row unchanged — the echoed `project` is the only tell.
        print(
            "The server did not apply the move — it predates `--worktree`. "
            "Nothing changed.",
            file=sys.stderr,
        )
        return 1
    if "project_id" in body and (
        not isinstance(updated, dict) or updated.get("project_id") != body["project_id"]
    ):
        # Same tell as above: an older server drops `project_id` and echoes
        # the row it already had.
        print(
            "The server did not file the session under the project — it "
            "predates `--project`.",
            file=sys.stderr,
        )
        return 1
    if getattr(args, "json", False):
        print(_json.dumps(updated, indent=2))
        return 0

    changes: list[str] = []
    if "name" in body:
        changes.append(f'title set to "{body["name"]}"')
    if "task_id" in body:
        changes.append(
            f"linked to task {body['task_id']}" if body["task_id"] else "task unlinked"
        )
    if "project" in body:
        changes.append(
            f"moved to worktree {body['worktree_name']} ({body['project']})"
            if body.get("worktree_name")
            else f"moved to the main checkout ({body['project']})"
        )
    if "project_id" in body:
        changes.append(
            f"filed under project {project_label}"
            if body["project_id"]
            else "filed under No project"
        )
    print(f"Updated session {instance_id} — {', '.join(changes)}.")
    return 0


def _send_user_message(args, api_key: str, instance_id: str, content: str) -> dict:
    """POST a USER message to a session via the agent-facing message endpoint.

    Reuses ``POST /api/v1/messages/user`` — the same primitive the web/app use —
    which inserts a ``sender_type=USER`` message, flips the instance back to
    ACTIVE, and broadcasts it into the running agent's input. User-scoped by the
    API key, so it only ever reaches the caller's own sessions.
    """
    return request(
        args,
        api_key,
        "POST",
        "/api/v1/messages/user",
        json={"agent_instance_id": instance_id, "content": content},
    )


def _cmd_message(args, api_key: str) -> int:
    from vicoa.commands.session_message import cmd_message

    return cmd_message(args, api_key)


def _cmd_continue(args, api_key: str) -> int:
    """Sugar for the 90% case: send the literal ``continue`` to a session.

    This is what an auto-continue automation calls once a rate-limited session's
    window has reset — the CLI equivalent of typing ``continue`` in the TUI.
    """
    instance_id = _require_session_id(args.session_id)
    result = _send_user_message(args, api_key, instance_id, "continue")
    if getattr(args, "json", False):
        print(_json.dumps(result, indent=2))
        return 0
    print(f"Continued session {instance_id}.")
    return 0


def archive_session(args, api_key: str, instance_id: str) -> Optional[str]:
    """Archive one session and the open ones it started, like the app's Archive.

    ``None`` when done, else the server's reason, so a caller archiving
    several can report one failure and carry on. A transport error or a 401
    still exits, as every ``request`` does. A task linked to the session is
    left as it is.
    """
    from vicoa.commands._api import RequestError

    try:
        request(
            args,
            api_key,
            "PUT",
            f"/api/v1/agent-instances/{instance_id}/status",
            json={"status": "COMPLETED", ARCHIVE_STARTED_PARAM: True},
            raise_on_error=True,
        )
    except RequestError as exc:
        return exc.detail
    return None


_CANT_ARCHIVE_SELF = (
    "what runs this session can't wait for the end of its turn, and archiving "
    "it now would cut the turn off. Update Vicoa, or archive it from the app."
)
_SERVER_CANT_ARCHIVE_SELF = (
    "the Vicoa server can't wait for the end of this session's turn, and "
    "archiving it now would cut the turn off. Update the server, or archive it "
    "from the app."
)


def _own_session_id() -> Optional[str]:
    raw = os.environ.get("VICOA_AGENT_INSTANCE_ID")
    try:
        return str(UUID(raw)) if raw else None
    except ValueError:
        return None


def archive_own_session(
    args, api_key: str, instance_id: str
) -> tuple[Optional[str], bool]:
    """Archive the session this command runs in when its agent's turn ends
    (``protocol/self_archive.py``), or at once for a terminal session, whose
    wrapper survives an archive.

    Returns the error (``None`` on success) and whether the archive waits for
    the turn's end.
    """
    try:
        session = request(
            args,
            api_key,
            "GET",
            f"/api/v1/agent-instances/{instance_id}",
            raise_on_error=True,
        )
    except RequestError as exc:
        return exc.detail, False
    metadata = session.get("instance_metadata") if isinstance(session, dict) else None
    if not isinstance(metadata, dict):
        metadata = {}
    if metadata.get(SELF_ARCHIVE) == SELF_ARCHIVE_AFTER_TURN:
        try:
            request(
                args,
                api_key,
                "POST",
                f"/api/v1/agent-instances/{instance_id}/archive-after-turn",
                raise_on_error=True,
            )
        except RequestError as exc:
            # The GET above found the session, so a 404 means a server
            # without this endpoint.
            if exc.status_code == 404:
                return _SERVER_CANT_ARCHIVE_SELF, False
            return exc.detail, False
        return None, True
    if metadata.get("source") == "terminal":
        return archive_session(args, api_key, instance_id), False
    return _CANT_ARCHIVE_SELF, False


def _cmd_archive(args, api_key: str) -> int:
    """Archive each session given; report every one, exit 1 if any failed."""
    ids = [_require_session_id(ref) for ref in args.session_ids]
    own = _own_session_id()
    results: list[dict[str, Any]] = []
    for instance_id in ids:
        if instance_id == own:
            problem, after_turn = archive_own_session(args, api_key, instance_id)
        else:
            problem, after_turn = archive_session(args, api_key, instance_id), False
        results.append(
            {
                "id": instance_id,
                "archived": problem is None and not after_turn,
                "after_turn": after_turn,
                "error": problem,
            }
        )
        if getattr(args, "json", False):
            continue
        if problem:
            print(f"Couldn't archive {instance_id}: {problem}", file=sys.stderr)
        elif after_turn:
            print("This session will be archived when this turn ends.")
        else:
            print(f"Archived session {instance_id}.")
    if getattr(args, "json", False):
        print(_json.dumps(results, indent=2))
    return 0 if all(r["error"] is None for r in results) else 1


# ---------------------------------------------------------------------------
# session share / unshare — public links (collaboration P4, from the CLI)
# ---------------------------------------------------------------------------


def _share_url(args, token: str) -> str:
    """The viewer URL for a link token: ``<web>/share/<token>``.

    The server hands back the token only; the page lives on the web app, whose
    origin the CLI already knows as the auth handoff URL (``VICOA_AUTH_URL``
    for a self-hosted install), overridable per call with ``--web-url``.
    """
    from vicoa.constants import DEFAULT_AUTH_URL

    base = getattr(args, "web_url", None) or DEFAULT_AUTH_URL
    return f"{str(base).rstrip('/')}/share/{token}"


def _session_ref_or_self(args) -> str:
    """The positional session, else the session this command runs inside.

    ``vicoa session share`` with no id from within a Vicoa session shares
    *that* session — the whole point when an agent is attaching its own
    transcript to the PR it just opened.
    """
    ref = getattr(args, "session_id", None)
    if ref:
        return str(ref)
    self_id = os.environ.get("VICOA_AGENT_INSTANCE_ID")
    if self_id:
        return self_id
    print(
        "Error: no session given and VICOA_AGENT_INSTANCE_ID is not set — pass a "
        "session id (`vicoa session ls`).",
        file=sys.stderr,
    )
    sys.exit(2)


def _print_share_table(args, links: list[dict]) -> None:
    if not links:
        print("No live share links.")
        return
    header = f"{'AUDIENCE':<14} {'VIEWS':>5}  {'EXPIRES':<19}  {'LINK':<{_ID_W}}  URL"
    print(header)
    print("-" * len(header))
    for link in links:
        expires = (
            _local_time(link.get("expires_at")) if link.get("expires_at") else "never"
        )
        print(
            f"{str(link.get('audience') or ''):<14} "
            f"{link.get('view_count', 0):>5}  "
            f"{expires:<19}  "
            f"{_or_dash(link.get('id')):<{_ID_W}}  "
            f"{_share_url(args, str(link.get('token') or ''))}"
        )
    print(f"\n{len(links)} link(s).")


def _live_links(args, api_key: str, instance_id: str) -> list[dict]:
    """The session's unrevoked links, newest first (the server's order)."""
    return (
        request(
            args,
            api_key,
            "GET",
            "/api/v1/shares",
            params={"agent_instance_id": instance_id},
        )
        or []
    )


def _equivalent_share(link: dict, body: dict) -> bool:
    """Whether an existing live link would show a viewer exactly what a new
    one built from ``body`` would — so a second ``share`` reuses it instead of
    minting a twin. A link with an expiry is never reused: the caller asked
    for a window measured from now."""
    return (
        link.get("expires_at") is None
        and body.get("expires_in_days") is None
        and link.get("audience") == body.get("audience")
        and bool(link.get("show_owner")) == bool(body.get("show_owner"))
        and bool(link.get("show_branch")) == bool(body.get("show_branch"))
    )


def _cmd_share(args, api_key: str) -> int:
    """Mint (or reuse) a public link to a session and print its URL.

    Prints only the URL on success so it composes: ``gh pr comment 12 --body
    "Session: $(vicoa session share)"``. ``--list`` shows the live links
    instead; ``--json`` prints the link record with ``url`` added.
    """
    instance_id = _require_session_id(_session_ref_or_self(args))
    links = _live_links(args, api_key, instance_id)
    if getattr(args, "list", False):
        if getattr(args, "json", False):
            for link in links:
                link["url"] = _share_url(args, str(link.get("token") or ""))
            print(_json.dumps(links, indent=2))
        else:
            _print_share_table(args, links)
        return 0

    body: dict[str, Any] = {
        "kind": "session",
        "agent_instance_id": instance_id,
        "audience": getattr(args, "audience", None) or "public",
        "show_owner": bool(getattr(args, "show_owner", False)),
        "show_branch": bool(getattr(args, "show_branch", False)),
    }
    expires = getattr(args, "expires", None)
    if expires:
        body["expires_in_days"] = int(expires)

    existing: Optional[dict] = None
    if not getattr(args, "new", False):
        # Newest first from the server; the first equivalent one is the one a
        # previous `share` handed out, so hand it out again.
        existing = next((lk for lk in links if _equivalent_share(lk, body)), None)
    reused = existing is not None
    link: dict = existing or request(args, api_key, "POST", "/api/v1/shares", json=body)
    url = _share_url(args, str(link.get("token") or ""))
    if getattr(args, "json", False):
        link["url"] = url
        link["reused"] = reused
        print(_json.dumps(link, indent=2))
        return 0
    print(url)
    return 0


def _cmd_unshare(args, api_key: str) -> int:
    """Revoke one link (``--link``) or every live link (``--all``) on a session.

    A revoked URL is dead wherever it was pasted, so this never guesses: with
    neither flag it lists what it would revoke and exits 2.
    """
    instance_id = _require_session_id(_session_ref_or_self(args))
    links = _live_links(args, api_key, instance_id)
    link_ref = getattr(args, "link", None)
    if link_ref:
        matches = [lk for lk in links if str(lk.get("id", "")) == link_ref.strip()]
        if len(matches) != 1:
            what = "no live link" if not matches else f"{len(matches)} links"
            print(
                f"Error: {what} on this session match '{link_ref}' "
                "(`vicoa session share <id> --list`).",
                file=sys.stderr,
            )
            return 1
        targets = matches
    elif getattr(args, "all", False):
        targets = links
    else:
        print(
            "Pass --link <LINK_ID> to revoke one link, or --all for every live "
            "link on this session:",
            file=sys.stderr,
        )
        _print_share_table(args, links)
        return 2
    for link in targets:
        request(args, api_key, "DELETE", f"/api/v1/shares/{link['id']}")
    if getattr(args, "json", False):
        print(_json.dumps({"revoked": [str(lk["id"]) for lk in targets]}, indent=2))
        return 0
    if not targets:
        print("No live share links to revoke.")
    else:
        print(f"Revoked {len(targets)} link(s) on session {instance_id}.")
    return 0


# ---------------------------------------------------------------------------
# session start — spawn a new session (mirrors the desktop "New Session")
# ---------------------------------------------------------------------------


def _load_agent_catalog():
    """Deferred import of the static catalog + its permission-mode sets.

    Kept out of module load (``cli.py`` imports this module eagerly) since it's
    only needed when actually spawning. ``protocol`` is on the path in both the
    source tree and the frozen daemon — ``machine_daemon`` imports it the same
    way — so this resolves in a packaged CLI too. Efforts are not in it: which
    ones a model takes is the machine's CLI's answer
    (``_check_effort_on_machine``).
    """
    from protocol.agent_catalog import AGENT_CATALOG, PERMISSION_MODES

    return AGENT_CATALOG, PERMISSION_MODES


def _agent_entry(catalog: dict, agent_id: str) -> Optional[dict]:
    for agent in catalog.get("agents", []):
        if agent.get("id") == agent_id:
            return agent
    return None


def _fetch_machines(args, api_key: str) -> list[dict]:
    data = request(args, api_key, "GET", "/api/v1/machines")
    return data.get("machines", []) if isinstance(data, dict) else []


def _machine_label(m: dict) -> str:
    return m.get("display_name") or m.get("hostname") or _or_dash(m.get("machine_id"))


# Mirrors ``settings.liveness_online_threshold_seconds`` (90) and the web's
# ``LIVENESS_ONLINE_THRESHOLD_MS`` in apps/web/lib/session-liveness.ts: daemons
# beat every 30s, so ~3 missed beats means offline. Kept as a local constant
# rather than importing ``shared.database.liveness`` — that pulls in the DB/env
# settings module, which the lightweight REST-only CLI shouldn't need to load.
_MACHINE_ONLINE_THRESHOLD_SECONDS = 90


def _machine_online(m: dict) -> bool:
    """Whether a machine's daemon heartbeat is fresh enough to accept work."""
    from datetime import datetime, timezone

    ts = m.get("last_heartbeat_at")
    if not ts:
        return False
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return False
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    age = (datetime.now(timezone.utc) - dt).total_seconds()
    return age < _MACHINE_ONLINE_THRESHOLD_SECONDS


def _local_machine_id(args) -> Optional[str]:
    """The ``machine_id`` the local daemon persisted for this base URL, if any.

    The daemon writes it to ``~/.vicoa/daemon_state.json`` at registration, so
    this is how the CLI defaults ``--machine`` to "this host" — the same id the
    backend knows this machine by, not a recomputed fingerprint (which is only
    the create-time seed and can differ from the registered row).
    """
    try:
        from vicoa.constants import DEFAULT_API_URL
        from vicoa.machine_state import read_daemon_entry

        base_url = getattr(args, "base_url", None) or DEFAULT_API_URL
        entry = read_daemon_entry(base_url)
        mid = entry.get("machine_id") if isinstance(entry, dict) else None
        return str(mid) if mid else None
    except Exception:  # noqa: BLE001 - best-effort; missing state just means "no default"
        return None


def _print_machines(machines: list[dict]) -> None:
    if not machines:
        print(
            "No machines registered. Start the Vicoa daemon on a machine first "
            "(`vicoa daemon`)."
        )
        return
    header = (
        f"{'NAME':<20} {'HOSTNAME':<20} {'PLATFORM':<10} "
        f"{'STATUS':<8} {'LAST SEEN':<16}  {'ID':<{_ID_W}}"
    )
    print(header)
    print("-" * len(header))
    for m in machines:
        status = "online" if _machine_online(m) else "offline"
        print(
            f"{_fit(m.get('display_name') or '—', 20):<20} "
            f"{_fit(m.get('hostname') or '—', 20):<20} "
            f"{_fit(str(m.get('platform') or '—'), 10):<10} "
            f"{status:<8} "
            f"{_local_time(m.get('last_heartbeat_at')):<16}  "
            f"{_or_dash(m.get('machine_id'))}"
        )
    print(f"\n{len(machines)} machine(s).")


def _match_machine(machines: list[dict], ref: str) -> dict:
    """Resolve an explicit ref by full id or a name/hostname substring."""
    low = ref.strip().lower()
    for m in machines:
        if str(m.get("machine_id") or "").lower() == low:
            return m

    matches = [
        m
        for m in machines
        if low in (m.get("display_name") or "").lower()
        or low in (m.get("hostname") or "").lower()
    ]
    if not matches:
        print(
            f"No machine matching '{ref}'. "
            "Run `vicoa session start --list-machines` to see them.",
            file=sys.stderr,
        )
        sys.exit(1)
    if len(matches) > 1:
        shown = ", ".join(
            f"{_machine_label(m)} ({m.get('machine_id')})" for m in matches
        )
        print(
            f"'{ref}' is ambiguous — matches {shown}. Pass the full machine id.",
            file=sys.stderr,
        )
        sys.exit(1)
    return matches[0]


def _select_machine(args, api_key: str, ref: Optional[str]) -> dict:
    """Pick the target machine — an explicit ``--machine`` or this local host.

    With no ref we default to the machine this host's daemon registered (read
    from local daemon state), matching the desktop's "runs on this computer"
    default. If there's no local daemon we can't guess a remote one, so we fail
    with guidance rather than silently picking someone else's machine.
    """
    machines = _fetch_machines(args, api_key)
    if not machines:
        print(
            "No machines registered. Start the Vicoa daemon on a machine first "
            "(`vicoa daemon`).",
            file=sys.stderr,
        )
        sys.exit(1)

    if ref:
        return _match_machine(machines, ref)

    local_id = _local_machine_id(args)
    if not local_id:
        print(
            "No --machine given and no local daemon found on this host.\n"
            "Pass --machine (see `vicoa session start --list-machines`) or run "
            "`vicoa daemon` here first.",
            file=sys.stderr,
        )
        sys.exit(1)
    for m in machines:
        if str(m.get("machine_id")) == local_id:
            return m
    print(
        f"This host's daemon ({local_id}) isn't registered on this server. "
        "Run `vicoa daemon` here, or pass --machine.",
        file=sys.stderr,
    )
    sys.exit(1)


def _resolve_spawn_directory(
    directory: str, machine_id: str, local_id: Optional[str]
) -> Optional[str]:
    """Make ``--dir`` absolute where we can, or return None if we can't.

    The daemon receives the path verbatim and has no idea where the caller's
    shell was, so a relative ``--dir .`` would start the session somewhere
    arbitrary. When the session runs on this host, resolve it against our cwd
    (that is what the caller meant). For another machine our cwd means
    nothing, so the caller has to spell the path out. ``~`` paths pass through
    unchanged, as before: they mean the target machine's home.
    """
    if os.path.isabs(directory) or directory.startswith("~"):
        return directory
    if local_id is not None and machine_id == local_id:
        return os.path.abspath(directory)
    return None


def _fetch_machine_models(args, api_key: str, machine_id: str) -> Optional[dict]:
    """What the machine's daemon and sessions reported, per agent:
    ``agent_models`` (hidden ones included) and ``agent_modes``, the permission
    modes. ``None`` when the server has no such route (an older server)."""
    try:
        data = request(
            args,
            api_key,
            "GET",
            f"/api/v1/machines/{machine_id}/agent-models",
            params={"include_hidden": "true"},
            raise_on_error=True,
        )
    except RequestError:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("agent_models"), dict):
        return None
    return {
        "agent_models": data["agent_models"],
        "agent_modes": data.get("agent_modes") or {},
    }


def _check_effort_on_machine(
    args,
    api_key: str,
    machine: dict,
    agent: str,
    meta: dict,
    *,
    asked_for: bool = True,
) -> None:
    """Refuse an effort the machine's CLI doesn't list for the chosen model, or
    leave it out when it wasn't ``asked_for`` but taken from this session.

    The model is ``--model``, or the agent's own default when none was given.
    Only checked when the machine reported that model with its efforts; with
    no report (an older daemon, a model it never listed) the daemon passes the
    effort on and the agent CLI is the judge.
    """
    key = "reasoning_effort" if agent == "codex" else "thinking_effort"
    effort = meta.get(key)
    if not effort:
        return
    lists = _fetch_machine_models(args, api_key, str(machine["machine_id"])) or {}
    models = lists.get("agent_models", {}).get(agent) or []
    entries = [e for e in models if isinstance(e, dict)]
    model = meta.get("model")
    entry = next(
        (
            e
            for e in entries
            if (e.get("id") == model if model else e.get("is_default"))
        ),
        None,
    )
    if entry is None:
        return
    efforts = entry.get("efforts")
    if not isinstance(efforts, list) or effort in efforts:
        return
    which = f"'{entry['id']}'" if model else f"The default model ('{entry['id']}')"
    where = _machine_label(machine)
    if not asked_for:
        del meta[key]
        print(
            f"{which} on {where} doesn't take this session's effort '{effort}', "
            "so it starts on its default.",
            file=sys.stderr,
        )
        return
    if efforts:
        print(
            f"{which} on {where} doesn't take effort '{effort}'. "
            f"Its efforts: {', '.join(efforts)}.",
            file=sys.stderr,
        )
    else:
        print(
            f"{which} on {where} has no effort setting; drop --effort.",
            file=sys.stderr,
        )
    sys.exit(2)


def _print_machine_models(
    machine: dict, lists: dict, agent_filter: Optional[str]
) -> int:
    """``--list-models --machine``: the machine's own lists, each model with
    the efforts it takes, and the permission modes."""
    agents = sorted(lists["agent_models"])
    if agent_filter:
        agents = [a for a in agents if a == agent_filter]
    print(f"Models on {_machine_label(machine)}:")
    if not agents:
        print(
            "\n  (nothing reported yet: the daemon lists them when it starts, "
            "and each session reports its own)"
        )
        return 0
    for agent in agents:
        print(f"\n{agent}")
        for entry in lists["agent_models"].get(agent) or []:
            if not isinstance(entry, dict) or not entry.get("id"):
                continue
            marks = "*" if entry.get("is_default") else ""
            line = f"  {entry['id']}{marks}"
            if entry.get("label") and entry["label"] != entry["id"]:
                line += f"  ({entry['label']})"
            efforts = entry.get("efforts")
            if isinstance(efforts, list):
                line += f"  efforts: {', '.join(efforts) if efforts else 'none'}"
            if entry.get("more"):
                line += "  [more]"
            print(line)
        modes = lists["agent_modes"].get(agent) or []
        if modes:
            named = (f"{mode['id']} ({mode['label']})" for mode in modes)
            print(f"  permission modes: {', '.join(named)}")
    print(
        "\n(* = default; [more] = an older version, or one the agent's own picker hides)"
    )
    return 0


def _print_models(catalog: dict, agent_filter: Optional[str]) -> int:
    agents = catalog.get("agents", [])
    if agent_filter:
        agents = [a for a in agents if a.get("id") == agent_filter]
        if not agents:
            known = ", ".join(a["id"] for a in catalog.get("agents", []))
            print(
                f"Unknown agent '{agent_filter}'. Known agents: {known}.",
                file=sys.stderr,
            )
            return 2

    def _ids(entries: Optional[list]) -> str:
        out = []
        for e in entries or []:
            out.append(f"{e['id']}*" if e.get("is_default") else e["id"])
        return ", ".join(out) if out else "—"

    for agent in agents:
        print(f"\n{agent.get('label', agent['id'])}  ({agent['id']})")
        print(f"  models:           {_ids(agent.get('models'))}")
        if agent.get("thinking_efforts"):
            print(f"  thinking efforts: {_ids(agent.get('thinking_efforts'))}")
        if agent.get("reasoning_efforts"):
            print(f"  reasoning efforts:{_ids(agent.get('reasoning_efforts'))}")
        if agent.get("permission_modes"):
            print(f"  permission modes: {_ids(agent.get('permission_modes'))}")
        if agent.get("modes"):
            print(f"  modes:            {_ids(agent.get('modes'))}")
    print("\n(* = default)")
    return 0


def _apply_profile_defaults(args, profile: dict) -> None:
    """Fill unset session-start flags from a saved agent profile.

    Only *unset* ones: an explicit `--model` on the command line beats the
    preset, which is the same "shortcut, never a cage" rule the web pickers
    follow. The profile's `config` is stored in the SessionConfig shape, so the
    keys map across with no translation.
    """
    if not getattr(args, "agent", None):
        args.agent = profile.get("agent")
    config = profile.get("config") or {}
    # Even on another agent than the profile's: one that has no such mode is
    # refused, rather than started with more freedom than the profile gives.
    if not getattr(args, "permission_mode", None) and config.get("permission_mode"):
        args.permission_mode = config["permission_mode"]
    if args.agent != profile.get("agent"):
        return
    if not getattr(args, "model", None) and config.get("model"):
        args.model = config["model"]
    if not getattr(args, "effort", None):
        # One flag, two per-agent keys — whichever the profile's agent uses.
        args.effort = config.get("thinking_effort") or config.get("reasoning_effort")
    if not getattr(args, "opencode_mode", None) and config.get("opencode_mode"):
        args.opencode_mode = config["opencode_mode"]


def _say_where_it_usually_runs(
    args, api_key: str, profile: dict, machine_id: str
) -> None:
    """Name the saved agent's default computer when the session starts elsewhere.

    It isn't used by itself: ``--dir`` is a folder on the computer the command
    runs on, and a daemon creates a start folder it doesn't have.
    """
    usual_id = profile.get("default_machine_id")
    if not usual_id or usual_id == machine_id:
        return
    for m in _fetch_machines(args, api_key):
        if str(m.get("machine_id")) == usual_id:
            print(
                f"{profile['name']} usually runs on {_machine_label(m)}. To start it "
                "there, pass --machine and a --dir on that computer.",
                file=sys.stderr,
            )
            return


def _take_own_settings(
    args, api_key: str, own_id: str, profile: Optional[dict]
) -> frozenset[str]:
    """Fill unset flags with what this session runs on now, and return which.

    Its model goes to the same agent only, and its effort to the same model only.
    A saved agent brings settings of its own, unless this session runs as it: then
    what was picked in this session since wins over what is saved.
    """
    from vicoa.commands.session_started import runs_on

    if args.agent and args.model:
        return frozenset()
    try:
        session = request(
            args,
            api_key,
            "GET",
            f"/api/v1/agent-instances/{own_id}",
            raise_on_error=True,
        )
    except RequestError as exc:
        # The command may go to another server or account than this session is on.
        if exc.status_code == 404:
            return frozenset()
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)
    own = runs_on(session)
    if own is None or (
        profile is not None and own.agent_profile_id != str(profile["id"])
    ):
        return frozenset()
    taken: set[str] = set()
    if not args.agent:
        args.agent = own.agent
        taken.add("agent")
    if args.agent == own.agent and not args.model and own.model:
        args.model = own.model
        taken.add("model")
        if not args.effort and own.effort:
            args.effort = own.effort
            taken.add("effort")
    if taken:
        settings = ", ".join(
            value for value in (args.agent, args.model, args.effort) if value
        )
        print(
            f"Runs on {settings}. What you didn't name is this session's; pass "
            "--agent, --model or --effort to choose.",
            file=sys.stderr,
        )
    return frozenset(taken)


def _validate_and_build_metadata(
    args, agent: str, taken: frozenset[str] = frozenset()
) -> dict:
    """Validate the picked config against the catalog and build spawn metadata.

    What was ``taken`` from this session (``_take_own_settings``) is in use
    already, so the catalog needn't know it: an agent the user added, say.

    Mirrors the web's ``toSpawnMetadata`` (apps/web/lib/agent-catalog.ts): the
    daemon's ``_extract_*`` helpers read these exact keys when building the
    headless command. Unknown effort/permission/mode values are hard errors;
    an unrecognised model is a soft warning (per-install ACP/opencode models
    aren't in the static catalog), so the daemon still applies it best-effort.
    """
    from protocol.agent_catalog import accepts_permission_mode

    catalog, permission_modes = _load_agent_catalog()
    entry = _agent_entry(catalog, agent)
    if entry is None and "agent" in taken:
        entry = {}
    if entry is None:
        known = ", ".join(a["id"] for a in catalog.get("agents", []))
        print(f"Unknown agent '{agent}'. Known agents: {known}.", file=sys.stderr)
        sys.exit(2)

    model = getattr(args, "model", None)
    effort = getattr(args, "effort", None)
    permission_mode = getattr(args, "permission_mode", None)
    opencode_mode = getattr(args, "opencode_mode", None)

    # Soft-validate the model against the static catalog.
    if model and "model" not in taken:
        known_models = {m["id"] for m in entry.get("models") or []}
        if known_models and model not in known_models:
            print(
                f"Warning: '{model}' isn't a catalog model for {agent} "
                f"({', '.join(sorted(known_models))}); passing it through anyway.",
                file=sys.stderr,
            )

    # Effort routes to a per-agent key. Only its shape is checked here: which
    # efforts a model takes depends on the machine's CLI, so
    # `_check_effort_on_machine` checks that once the machine is known.
    # Antigravity has no effort of its own: it is part of the model id.
    if effort:
        if agent == "antigravity":
            print(
                "Warning: Antigravity's effort is part of the model id "
                "(e.g. gemini-3.8-flash-high); --effort ignored.",
                file=sys.stderr,
            )
            effort = None
        elif not is_valid_effort_id(effort):
            print(
                f"Invalid effort '{effort}' for {agent}. "
                "See each model's efforts with `vicoa session start --list-models "
                "--machine <machine>`.",
                file=sys.stderr,
            )
            sys.exit(2)

    if permission_mode:
        valid = permission_modes.get(agent)
        # Only hard-fail when the agent declares a permission-mode set; ACP
        # agents validate against their live session, so pass through otherwise.
        if valid and not accepts_permission_mode(agent, permission_mode):
            print(
                f"Invalid --permission-mode '{permission_mode}' for {agent}. "
                f"Valid: {', '.join(sorted(valid))}.",
                file=sys.stderr,
            )
            sys.exit(2)

    if opencode_mode:
        if agent != "opencode":
            print(
                "Warning: --opencode-mode only applies to opencode; ignored.",
                file=sys.stderr,
            )
            opencode_mode = None
        else:
            valid_modes = {e["id"] for e in entry.get("modes") or []}
            if valid_modes and opencode_mode not in valid_modes:
                print(
                    f"Invalid --opencode-mode '{opencode_mode}'. "
                    f"Valid: {', '.join(sorted(valid_modes))}.",
                    file=sys.stderr,
                )
                sys.exit(2)

    meta: dict[str, Any] = {}
    name = getattr(args, "name", None)
    if name:
        meta["name"] = name

    if agent == "claude":
        if model:
            meta["model"] = model
        if effort:
            meta["thinking_effort"] = effort
            # Dual-write for old daemons, exactly as the web does.
            meta["enable_thinking"] = effort != "off"
        if permission_mode:
            meta["permission_mode"] = permission_mode
    elif agent == "codex":
        if model:
            meta["model"] = model
        if effort:
            meta["reasoning_effort"] = effort
        if permission_mode:
            meta["permission_mode"] = permission_mode
    elif agent == "opencode":
        if opencode_mode:
            meta["agent_mode"] = opencode_mode
        # `default`/`auto` keep OpenCode's own configured model.
        if model and model not in ("default", "auto"):
            meta["model"] = model
        if effort:
            meta["thinking_effort"] = effort
    else:  # pi/omp, Antigravity and the ACP agents (cursor/gemini/copilot/…)
        if model:
            meta["model"] = model
        if effort:
            meta["thinking_effort"] = effort
        if permission_mode:
            meta["permission_mode"] = permission_mode

    return meta


def _wait_for_status(
    args, api_key: str, instance_id: str, timeout: float
) -> Optional[str]:
    """Poll the instance until it leaves STARTING, or the timeout elapses.

    Returns the last-seen status. The spawn is asynchronous — the daemon claims
    the request and launches out of band — so this gives ``--wait`` callers a
    concrete "it's running" (or the error the daemon reported) instead of just
    a freshly-minted id.
    """
    import time

    endpoint = f"/api/v1/agent-instances/{instance_id}"
    deadline = time.monotonic() + timeout
    last: Optional[str] = None
    while True:
        header = request(args, api_key, "GET", endpoint)
        last = str(header.get("status") or "") if isinstance(header, dict) else last
        if last and last.upper() != "STARTING":
            return last
        if time.monotonic() >= deadline:
            return last
        time.sleep(2.0)


def _cmd_start(args, api_key: str) -> int:
    """Spawn a new session on a chosen machine (the desktop "New Session")."""
    as_json = getattr(args, "json", False)

    # Discovery short-circuits: list machines or the model/agent catalog.
    if getattr(args, "list_machines", False):
        machines = _fetch_machines(args, api_key)
        if as_json:
            print(_json.dumps({"machines": machines}, indent=2))
        else:
            _print_machines(machines)
        return 0
    if getattr(args, "list_models", False):
        catalog, _ = _load_agent_catalog()
        agent_filter = getattr(args, "agent", None)
        if getattr(args, "machine", None):
            machine = _select_machine(args, api_key, args.machine)
            lists = _fetch_machine_models(args, api_key, str(machine["machine_id"]))
            if lists is None:
                print(
                    "This server doesn't serve per-machine model lists; "
                    "showing the catalog instead.",
                    file=sys.stderr,
                )
            elif as_json:
                if agent_filter:
                    lists = {
                        key: {k: v for k, v in agents.items() if k == agent_filter}
                        for key, agents in lists.items()
                    }
                print(_json.dumps(lists, indent=2))
                return 0
            else:
                return _print_machine_models(machine, lists, agent_filter)
        if as_json:
            agents = catalog.get("agents", [])
            if agent_filter:
                agents = [a for a in agents if a.get("id") == agent_filter]
            print(_json.dumps({"agents": agents}, indent=2))
            return 0
        return _print_models(catalog, agent_filter)

    machine_ref = getattr(args, "machine", None)
    directory = getattr(args, "dir", None)
    if not directory:
        print(
            "--dir is required to start a session.\n"
            "See machines with `vicoa session start --list-machines` and models "
            "with `vicoa session start --list-models`.",
            file=sys.stderr,
        )
        return 2

    # A saved agent supplies the provider/model/config; any flag the caller
    # typed still wins, because a preset is a shortcut, not a cage. The server
    # is what actually applies the profile's instructions — it re-reads them
    # from `agent_profile_id` rather than trusting anything sent here.
    profile = None
    if getattr(args, "agent_profile", None):
        from vicoa.commands.agent import resolve_profile_by_name

        profile = resolve_profile_by_name(args, api_key, args.agent_profile)
    own_id = _own_session_id()
    taken = (
        _take_own_settings(args, api_key, own_id, profile) if own_id else frozenset()
    )
    if profile is not None:
        _apply_profile_defaults(args, profile)

    from vicoa.commands.session_message import read_text
    from vicoa.commands.session_started import (
        UNATTENDED_PERMISSION_MODES,
        can_start_in_new_worktree,
        worktree_setup_needs_approval,
    )

    agent = (getattr(args, "agent", None) or "claude").strip().lower()
    starter_id = None if getattr(args, "detached", False) else own_id
    if starter_id is not None and not getattr(args, "permission_mode", None):
        args.permission_mode = UNATTENDED_PERMISSION_MODES.get(agent)
        if args.permission_mode:
            print(
                f"Permission mode: {args.permission_mode}, so that it doesn't wait "
                "for approvals. Pass --permission-mode to choose another.",
                file=sys.stderr,
            )
    metadata = _validate_and_build_metadata(args, agent, taken)

    machine = _select_machine(args, api_key, machine_ref)
    machine_id = str(machine["machine_id"])
    if profile is not None and not machine_ref:
        _say_where_it_usually_runs(args, api_key, profile, machine_id)
    _check_effort_on_machine(
        args, api_key, machine, agent, metadata, asked_for="effort" not in taken
    )

    worktree = getattr(args, "worktree", None)
    if worktree is not None:
        if not can_start_in_new_worktree(machine):
            print(
                f"The Vicoa CLI on {_machine_label(machine)} is too old to start a "
                "session in a new worktree. Update it there, or create the "
                "worktree yourself and pass its path with --dir.",
                file=sys.stderr,
            )
            return 1
        metadata[WORKTREE] = {
            "new": True,
            **({"name": worktree.strip()} if worktree.strip() else {}),
        }

    local_machine_id = _local_machine_id(args)
    resolved_dir = _resolve_spawn_directory(directory, machine_id, local_machine_id)
    if resolved_dir is None:
        print(
            f"--dir {directory!r} is a relative path, but the session runs on "
            f"{_machine_label(machine)}, not this machine. Pass the full path "
            "on that machine.",
            file=sys.stderr,
        )
        return 2
    directory = resolved_dir

    # A spawn-request only runs when the machine's daemon claims it. If the
    # daemon looks offline the request would silently queue forever, so refuse
    # by default — unless the caller explicitly wants it queued for whenever the
    # host next reconnects (a legit "start this when my laptop wakes" flow).
    online = _machine_online(machine)
    if not online:
        last_seen = _local_time(machine.get("last_heartbeat_at"))
        if getattr(args, "allow_offline", False):
            print(
                f"Warning: daemon on {_machine_label(machine)} looks offline "
                f"(last seen {last_seen}); queuing the request until it reconnects.",
                file=sys.stderr,
            )
        else:
            print(
                f"Daemon on {_machine_label(machine)} looks offline "
                f"(last seen {last_seen}). Start it with `vicoa daemon` on that "
                "machine, or pass --allow-offline to queue the request until it "
                "reconnects.",
                file=sys.stderr,
            )
            return 1

    body: dict[str, Any] = {"directory": directory, "agent": agent}
    if profile is not None:
        body["agent_profile_id"] = profile["id"]
    prompt = read_text(getattr(args, "prompt", None))
    if prompt:
        body["prompt"] = prompt
    if starter_id is not None:
        body["started_by_session_id"] = starter_id
    if metadata:
        body["metadata"] = metadata

    result = request(
        args,
        api_key,
        "POST",
        f"/api/v1/machines/{machine_id}/spawn-requests",
        json=body,
    )
    instance_id = (
        str(result.get("agent_instance_id")) if isinstance(result, dict) else ""
    )

    # Link a task if asked — mirrors `session update --task`, which drives the
    # task's status from the session server-side.
    task_id = getattr(args, "task", None)
    if task_id and instance_id:
        request(
            args,
            api_key,
            "PATCH",
            f"/api/v1/agent-instances/{instance_id}",
            json={"task_id": task_id},
        )

    final_status: Optional[str] = None
    if getattr(args, "wait", False) and instance_id:
        final_status = _wait_for_status(
            args, api_key, instance_id, timeout=getattr(args, "wait_timeout", 60.0)
        )

    if as_json:
        out = dict(result) if isinstance(result, dict) else {}
        out["machine_id"] = machine_id
        if final_status is not None:
            out["status"] = final_status
        print(_json.dumps(out, indent=2))
        return 0

    verb = "Started" if online else "Queued"
    print(
        f"{verb} {agent} session on {_machine_label(machine)} in {directory} "
        f"— session {instance_id}."
    )
    if final_status is not None:
        print(f"Status: {final_status}.")
    if worktree is not None:
        if machine_id == local_machine_id and worktree_setup_needs_approval(directory):
            print(
                "Its new worktree starts without the repository's setup commands: "
                "they aren't approved on this machine. Starting a session in a new "
                "worktree from the app asks for that."
            )
    if starter_id is not None:
        print(
            "When it finishes or needs something, that arrives here as a message; "
            "end your turn rather than wait for it."
            if result.get("started_by_session_id")
            else "This Vicoa server is too old to tell it who started it, and won't "
            "tell you when it finishes; check on it yourself."
        )
    print(
        f"Track it with `vicoa session get {instance_id}` "
        f"or send input with `vicoa session message {instance_id} '...'`."
    )
    return 0


def _cmd_import(args, api_key: str) -> int:
    from vicoa.commands.local_import import cmd_import

    return cmd_import(args, api_key)


_HANDLERS = {
    "start": _cmd_start,
    "ls": _cmd_ls,
    "import": _cmd_import,
    "get": _cmd_get,
    "update": _cmd_update,
    "message": _cmd_message,
    "continue": _cmd_continue,
    "archive": _cmd_archive,
    "share": _cmd_share,
    "unshare": _cmd_unshare,
}


def run_session_command(args) -> int:
    """Entry point wired into ``cli.py``'s dispatch for ``vicoa session``."""
    sub = getattr(args, "session_command", None)
    handler = _HANDLERS.get(sub) if sub else None
    if handler is None:
        print(
            "usage: vicoa session {start,ls,import,get,update,message,continue,archive,share,unshare} ...\n"
            "Run `vicoa session --help` for details.",
            file=sys.stderr,
        )
        return 2
    api_key = resolve_api_key(args)
    return handler(args, api_key)
