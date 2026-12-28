"""``vicoa agent`` — named agent profiles, their instructions and memory, and what
they report.

An "Agent" here is the user-facing preset: a saved provider + model + config +
instructions with a name, the same thing the web app's Agents page edits
(collaboration P1, `plans/todos/agent-profiles-p1.md`). Its main use from a
terminal is ``vicoa session start --agent-profile <name>``.

Talks to the agent-facing server (``agents.vicoa.ai``) with the same Bearer API
key every other ``vicoa`` command uses, hitting ``/api/v1/agents`` from
``servers/api/agent_profiles.py``. Auth/request/formatting helpers are reused
from :mod:`vicoa.commands.task` rather than duplicated — same server, same key,
same failure modes.
"""

from __future__ import annotations

import json as _json
import sys
from typing import Any, Optional
from uuid import uuid4

from vicoa.commands.instance import _own_session_id
from vicoa.commands.project import resolve_project_ref
from vicoa.commands.session_message import read_text
from vicoa.commands.task import _fit, _request, _resolve_api_key

_NAME_W = 24
_AGENT_W = 12


def resolve_profile_by_name(args, api_key: str, name: str) -> dict:
    """Find a non-archived profile by name, case-insensitively, or exit 2.

    Name (not id) is how a person addresses a profile in a terminal, and the
    server's uniqueness index is itself case-insensitive over non-archived rows,
    so this can only ever match one.
    """
    profiles = _request(args, api_key, "GET", "/api/v1/agents") or []
    wanted = name.strip().lower()
    for profile in profiles:
        if str(profile.get("name", "")).strip().lower() == wanted:
            return profile
    known = ", ".join(sorted(str(p.get("name")) for p in profiles)) or "(none yet)"
    print(
        f"No agent named '{name}'. Your agents: {known}.\n"
        "Create one with `vicoa agent add <name> --agent <id>`.",
        file=sys.stderr,
    )
    sys.exit(2)


def _print_table(profiles: list[dict]) -> None:
    if not profiles:
        print("No agents yet. Create one with `vicoa agent add <name> --agent <id>`.")
        return
    header = f"{'NAME':<{_NAME_W}} {'AGENT':<{_AGENT_W}} {'MODEL':<24} INSTRUCTIONS"
    print(header)
    print("-" * len(header))
    for p in profiles:
        config = p.get("config") or {}
        # A profile's value is mostly its instructions, so show whether it has
        # any rather than a truncated blob nobody can read at this width.
        instructions = "yes" if (p.get("system_prompt") or "").strip() else "—"
        archived = " (archived)" if p.get("is_archived") else ""
        print(
            f"{_fit(str(p.get('name', '')) + archived, _NAME_W):<{_NAME_W}} "
            f"{_fit(str(p.get('agent', '')), _AGENT_W):<{_AGENT_W}} "
            f"{_fit(str(config.get('model') or '—'), 24):<24} {instructions}"
        )


def _read_prompt_arg(value: Optional[str]) -> Optional[str]:
    """``@path`` reads from a file — a system prompt is usually too long to type
    and too awkward to quote inline."""
    if value is None:
        return None
    if value.startswith("@"):
        path = value[1:]
        try:
            with open(path, "r", encoding="utf-8") as fh:
                return fh.read()
        except OSError as exc:
            print(f"Error: could not read {path} ({exc}).", file=sys.stderr)
            sys.exit(2)
    return value


def _cmd_ls(args, api_key: str) -> int:
    profiles = (
        _request(
            args,
            api_key,
            "GET",
            "/api/v1/agents",
            params={"include_archived": "true"}
            if getattr(args, "include_archived", False)
            else None,
        )
        or []
    )
    if getattr(args, "json", False):
        print(_json.dumps({"agents": profiles}, indent=2))
        return 0
    _print_table(profiles)
    return 0


def _cmd_add(args, api_key: str) -> int:
    config: dict[str, Any] = {}
    agent = (args.agent or "claude").strip().lower()
    if getattr(args, "model", None):
        config["model"] = args.model
    # Effort routes to a per-agent key, exactly as the session-start flags do.
    effort = getattr(args, "effort", None)
    if effort:
        config["reasoning_effort" if agent == "codex" else "thinking_effort"] = effort
    if getattr(args, "permission_mode", None):
        config["permission_mode"] = args.permission_mode
    if getattr(args, "opencode_mode", None):
        config["opencode_mode"] = args.opencode_mode

    body: dict[str, Any] = {"name": args.name, "agent": agent, "config": config}
    system_prompt = _read_prompt_arg(getattr(args, "system_prompt", None))
    if system_prompt and system_prompt.strip():
        body["system_prompt"] = system_prompt
    for key, attr in (
        ("description", "description"),
        ("emoji", "emoji"),
        ("color", "color"),
        ("default_machine_id", "machine"),
    ):
        value = getattr(args, attr, None)
        if value:
            body[key] = value
    # Key, name, or id — the same forms `task --project` takes.
    project_ref = getattr(args, "project", None)
    if project_ref:
        project_id = resolve_project_ref(args, api_key, project_ref)
        if project_id is not None:
            body["default_project_id"] = project_id

    created = _request(args, api_key, "POST", "/api/v1/agents", json=body)
    if getattr(args, "json", False):
        print(_json.dumps(created, indent=2))
        return 0
    print(f"Created agent '{created['name']}' ({created['agent']}).")
    return 0


def _cmd_rm(args, api_key: str) -> int:
    profile = resolve_profile_by_name(args, api_key, args.name)
    _request(args, api_key, "DELETE", f"/api/v1/agents/{profile['id']}")
    if getattr(args, "json", False):
        print(_json.dumps({"deleted": profile["id"]}, indent=2))
        return 0
    # Automations referencing it keep running off their fallback snapshot; the
    # count lives on the dashboard's delete response, which this route omits.
    print(f"Deleted agent '{profile['name']}'.")
    return 0


# -- Instructions, memory and reports -----------------------------------------

_NOT_AN_AGENTS_SESSION = (
    "Run this in a session of the agent, or name the agent with "
    "--agent-profile <name> (`vicoa agent ls`)."
)


def _whose(args, api_key: str) -> dict[str, str]:
    """The agent named, else the one whose session this command runs in."""
    name = getattr(args, "agent_profile", None)
    if name:
        return {
            "agent_profile_id": str(resolve_profile_by_name(args, api_key, name)["id"])
        }
    session_id = _own_session_id()
    if session_id is None:
        print(_NOT_AN_AGENTS_SESSION, file=sys.stderr)
        sys.exit(2)
    return {"session_id": session_id}


def _document(
    args,
    api_key: str,
    method: str,
    path: str,
    body: dict[str, Any] | None = None,
) -> dict:
    return _request(
        args,
        api_key,
        method,
        f"/api/v1/agent-documents/{path}",
        params=_whose(args, api_key),
        json=body,
    )


def _print_or_rewrite(args, api_key: str, name: str) -> int:
    if args.rewrite is not None:
        body: dict[str, Any] = {"content": read_text(args.rewrite)}
        if args.revision is not None:
            body["base_revision"] = args.revision
        saved = _document(args, api_key, "PUT", name, body)
        if args.json:
            print(_json.dumps(saved, indent=2))
        else:
            print(f"Saved {saved['agent_name']}'s {name}.")
        return 0
    document = _document(args, api_key, "GET", name)
    if args.json:
        print(_json.dumps(document, indent=2))
        return 0
    if document["content"]:
        print(document["content"])
    # Not part of the document, which may be piped to a file and back.
    print(
        f"({document['agent_name']}'s {name}, revision {document['revision']}. To "
        f"replace the text: vicoa agent {name} --rewrite - --revision "
        f"{document['revision']})",
        file=sys.stderr,
    )
    return 0


def _cmd_memory(args, api_key: str) -> int:
    return _print_or_rewrite(args, api_key, "memory")


def _cmd_instructions(args, api_key: str) -> int:
    if args.add is not None:
        body = {"note": read_text(args.add)}
        if args.section:
            body["section"] = args.section
        done, path = "Added", "instructions/add"
    elif args.remove is not None:
        body = {"note": read_text(args.remove)}
        done, path = "Removed", "instructions/drop"
    else:
        return _print_or_rewrite(args, api_key, "instructions")
    if not body["note"]:
        print("Say which line.", file=sys.stderr)
        return 2
    saved = _document(args, api_key, "POST", path, body)
    if args.json:
        print(_json.dumps(saved, indent=2))
    elif saved["changed"]:
        print(f"{done}: {saved['line']}")
    else:
        print("The instructions say that already.")
    return 0


def _cmd_remember(args, api_key: str) -> int:
    note = read_text(args.note)
    if not note:
        print("Say what to remember.", file=sys.stderr)
        return 2
    body = {"note": note}
    if args.section:
        body["section"] = args.section
    saved = _document(args, api_key, "POST", "memory/add", body)
    if args.json:
        print(_json.dumps(saved, indent=2))
    elif saved["changed"]:
        print(f"Saved to memory: {saved['line']}")
    else:
        print("That is in memory already.")
    return 0


def _cmd_forget(args, api_key: str) -> int:
    note = read_text(args.note)
    if not note:
        print("Say which line to forget.", file=sys.stderr)
        return 2
    saved = _document(args, api_key, "POST", "memory/drop", {"note": note})
    if args.json:
        print(_json.dumps(saved, indent=2))
    else:
        print(f"Removed from memory: {saved['line']}")
    return 0


def _cmd_report(args, api_key: str) -> int:
    content = read_text(args.text)
    if not content:
        print("The report is empty. Nothing was posted.", file=sys.stderr)
        return 2
    session_id = _own_session_id()
    if session_id is None:
        print("A report is posted from a session of the agent.", file=sys.stderr)
        return 2
    posted = _request(
        args,
        api_key,
        "POST",
        "/api/v1/agent-reports",
        json={
            "session_id": session_id,
            "content": content,
            # The client retries a request whose reply was lost.
            "message_id": str(uuid4()),
        },
    )
    if args.json:
        print(_json.dumps(posted, indent=2))
    else:
        print("Posted to your chat with the user.")
    return 0


_HANDLERS = {
    "ls": _cmd_ls,
    "add": _cmd_add,
    "rm": _cmd_rm,
    "instructions": _cmd_instructions,
    "memory": _cmd_memory,
    "remember": _cmd_remember,
    "forget": _cmd_forget,
    "report": _cmd_report,
}


def run_agent_command(args) -> int:
    """Entry point wired into ``cli.py``'s dispatch for ``vicoa agent``."""
    sub = getattr(args, "agent_command", None)
    handler = _HANDLERS.get(sub) if sub else None
    if handler is None:
        print(
            f"usage: vicoa agent {{{','.join(_HANDLERS)}}} ...\n"
            "Run `vicoa agent --help` for details.",
            file=sys.stderr,
        )
        return 2
    api_key = _resolve_api_key(args)
    return handler(args, api_key)
