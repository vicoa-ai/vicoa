"""The prompts Codex sends when something needs the user's approval.

Codex says which answers it takes for a request, so a prompt carries its choices
together with the reply each one stands for.
"""

from __future__ import annotations

import json
import re
import shlex
from dataclasses import dataclass
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence

Reply = Dict[str, Any]

LABEL_ACCEPT = "Accept"
LABEL_ACCEPT_FOR_SESSION = "Accept for this session"
LABEL_ALWAYS_ACCEPT = "Always accept"
LABEL_DECLINE = "Decline"
LABEL_CANCEL = "Decline and stop"

# What people type instead of pressing the button, and the button texts of
# prompts posted by earlier versions.
_SYNONYMS = {
    "approve": LABEL_ACCEPT,
    "accept (session)": LABEL_ACCEPT_FOR_SESSION,
    "always allow": LABEL_ACCEPT_FOR_SESSION,
    "deny": LABEL_DECLINE,
    "cancel": LABEL_CANCEL,
    "stop": LABEL_CANCEL,
}

_ACCESS_VERBS = {"read": "Read", "write": "Read and write"}
_DIFF_LINES = 60
_TEXT_CHARS = 4000


@dataclass(frozen=True)
class Choice:
    label: str
    reply: Reply


@dataclass(frozen=True)
class Prompt:
    body: str
    choices: tuple[Choice, ...]
    declined: Reply
    #: The reply when the turn is stopped or ends before the user answers.
    cancelled: Reply

    @property
    def text(self) -> str:
        options = "\n".join(
            f"{number}. {choice.label}" for number, choice in enumerate(self.choices, 1)
        )
        return f"{self.body}\n\n[OPTIONS]\n{options}\n[/OPTIONS]"

    def choice(self, answer: str) -> Optional[Choice]:
        wanted = answer.strip().casefold()
        labels = (wanted, _SYNONYMS.get(wanted, "").casefold())
        return next((c for c in self.choices if c.label.casefold() in labels), None)

    def reply_to(self, answer: str) -> Reply:
        """Anything that isn't one of the choices declines: it approves nothing
        by accident and loses no work, as stopping the turn would."""
        choice = self.choice(answer)
        return choice.reply if choice else self.declined


def runs_a_command(params: Mapping[str, Any]) -> bool:
    """Whether this asks to run the command it names, and for nothing more than to
    leave the sandbox: not for a host, input to a running command or extra access."""
    return bool(params.get("command")) and not (
        params.get("kind") == "writeStdin"
        or params.get("networkApprovalContext")
        or params.get("additionalPermissions")
    )


def command_prompt(params: Mapping[str, Any]) -> Prompt:
    """``item/commandExecution/requestApproval``."""
    command = script_of(params.get("command") or "")
    network = params.get("networkApprovalContext") or {}
    if network.get("host"):
        lines = [f"Allow Codex to connect to `{network['host']}`?"]
    elif params.get("kind") == "writeStdin":
        lines = ["Allow Codex to send input to a running command?"]
    else:
        lines = ["Allow execution of this command?"]
    if command:
        lines.append(f"**Command:**\n{fenced(command, 'bash')}")
    if params.get("cwd"):
        lines.append(f"**Working directory:** `{params['cwd']}`")
    access = describe_access(params.get("additionalPermissions"))
    if access:
        lines.append("**Extra access:**\n" + _bullets(access))
    _add_reason(lines, params)

    available = params.get("availableDecisions")
    if not isinstance(available, list):
        available = ["accept", "acceptForSession"]
    choices = [choice for choice in map(_command_choice, available) if choice]
    return _decision_prompt(lines, choices)


def _command_choice(decision: Any) -> Optional[Choice]:
    if decision == "accept":
        return Choice(LABEL_ACCEPT, {"decision": decision})
    if decision == "acceptForSession":
        return Choice(LABEL_ACCEPT_FOR_SESSION, {"decision": decision})
    if not isinstance(decision, Mapping):
        return None
    rule = (decision.get("acceptWithExecpolicyAmendment") or {}).get(
        "execpolicy_amendment"
    )
    if rule:
        prefix = script_of(rule)
        if "\n" in prefix:
            return None
        label = f"Always accept commands that start with {one_line(prefix)}"
        return Choice(label, {"decision": dict(decision)})
    host_rule = (decision.get("applyNetworkPolicyAmendment") or {}).get(
        "network_policy_amendment"
    )
    if host_rule and host_rule.get("host"):
        verb = "accept" if host_rule.get("action") == "allow" else "block"
        label = f"Always {verb} connections to {one_line(str(host_rule['host']))}"
        return Choice(label, {"decision": dict(decision)})
    return None


def file_change_prompt(
    params: Mapping[str, Any], changes: Iterable[Mapping[str, Any]]
) -> Prompt:
    """``item/fileChange/requestApproval``, which names no files: ``changes``
    are those of the item it is about."""
    lines = ["Allow these file changes?"]
    room = _DIFF_LINES
    for change in changes:
        entry = f"**{change.get('path') or '?'}**"
        diff = str(change.get("diff") or "").splitlines()
        if diff and room > 0:
            entry += "\n" + fenced("\n".join(diff[:room]), "diff")
            if len(diff) > room:
                entry += f"\n{len(diff) - room} more lines"
            room -= len(diff)
        lines.append(entry)
    if params.get("grantRoot"):
        lines.append(f"**Also allows later changes in:** `{params['grantRoot']}`")
    _add_reason(lines, params)
    choices = [
        Choice(LABEL_ACCEPT, {"decision": "accept"}),
        Choice(LABEL_ACCEPT_FOR_SESSION, {"decision": "acceptForSession"}),
    ]
    return _decision_prompt(lines, choices)


def access_prompt(params: Mapping[str, Any]) -> Prompt:
    """``item/permissions/requestApproval``."""
    asked = params.get("permissions") or {}
    granted = {key: value for key, value in asked.items() if value is not None}
    lines = ["Allow Codex more access?"]
    access = describe_access(asked)
    if access:
        lines.append(_bullets(access))
    _add_reason(lines, params)
    refused: Reply = {"permissions": {}, "scope": "turn"}
    return Prompt(
        body="\n\n".join(lines),
        choices=(
            Choice(LABEL_ACCEPT, {"permissions": granted, "scope": "turn"}),
            Choice(
                LABEL_ACCEPT_FOR_SESSION, {"permissions": granted, "scope": "session"}
            ),
            Choice(LABEL_DECLINE, refused),
        ),
        declined=refused,
        cancelled=refused,
    )


def elicitation_prompt(params: Mapping[str, Any]) -> Optional[Prompt]:
    """``mcpServer/elicitation/request``: an MCP server's question, or Codex
    asking before it runs one of its tools.

    None for one with a form to fill in, or a mode we don't know: the user can't
    answer it with a button.
    """
    meta = params.get("_meta") or {}
    message = defuse_option_tags(str(params.get("message") or ""))
    server = params.get("serverName") or "An MCP server"
    lines = [message or f"`{server}` asks for your approval."]
    if params.get("mode") == "url":
        lines.append(f"{server} asks you to open {params.get('url')}")
    elif params.get("mode") != "form" or (params.get("requestedSchema") or {}).get(
        "properties"
    ):
        return None
    arguments = _tool_arguments(meta)
    if arguments:
        lines.append(fenced(arguments, "json"))
    if meta.get("tool_description"):
        lines.append(defuse_option_tags(one_line(str(meta["tool_description"]), 300)))

    def accept(persist: Optional[str]) -> Reply:
        extra = {"persist": persist} if persist else None
        return {"action": "accept", "content": None, "_meta": extra}

    declined: Reply = {"action": "decline", "content": None, "_meta": None}
    offered = meta.get("persist") or ()
    offered = (offered,) if isinstance(offered, str) else offered
    choices = [Choice(LABEL_ACCEPT, accept(None))]
    if "session" in offered:
        choices.append(Choice(LABEL_ACCEPT_FOR_SESSION, accept("session")))
    if "always" in offered:
        choices.append(Choice(LABEL_ALWAYS_ACCEPT, accept("always")))
    choices.append(Choice(LABEL_DECLINE, declined))
    return Prompt(
        body="\n\n".join(lines),
        choices=tuple(choices),
        declined=declined,
        cancelled={"action": "cancel", "content": None, "_meta": None},
    )


def _tool_arguments(meta: Mapping[str, Any]) -> str:
    shown = meta.get("tool_params_display")
    if isinstance(shown, list) and shown:
        arguments: Any = {
            str(item.get("display_name") or item.get("name")): item.get("value")
            for item in shown
            if isinstance(item, Mapping)
        }
    else:
        arguments = meta.get("tool_params")
    return json.dumps(arguments, indent=2, ensure_ascii=False) if arguments else ""


def describe_access(permissions: Any) -> List[str]:
    """A ``RequestPermissionProfile`` in words, one line per thing it opens."""
    if not isinstance(permissions, Mapping):
        return []
    out: List[str] = []
    if (permissions.get("network") or {}).get("enabled"):
        out.append("Use the network")
    files = permissions.get("fileSystem") or {}
    entries = files.get("entries")
    if entries:
        for entry in entries:
            verb = _ACCESS_VERBS.get(str(entry.get("access")), "No access to")
            out.append(f"{verb} {_describe_path(entry.get('path'))}")
        return out
    for key, verb in _ACCESS_VERBS.items():
        out.extend(f"{verb} `{path}`" for path in files.get(key) or ())
    return out


def _describe_path(path: Any) -> str:
    if not isinstance(path, Mapping):
        return "an unnamed path"
    if path.get("type") == "glob_pattern":
        return f"`{path.get('pattern')}`"
    if path.get("type") != "special":
        return f"`{path.get('path')}`"
    value = path.get("value") or {}
    name = {
        "root": "the whole disk",
        "minimal": "the system's basic files",
        "project_roots": "the project folder",
        "tmpdir": "the temporary folder",
        "slash_tmp": "`/tmp`",
    }.get(str(value.get("kind")), f"`{value.get('path')}`")
    return f"{name} (`{value['subpath']}`)" if value.get("subpath") else name


def _decision_prompt(lines: List[str], accepts: List[Choice]) -> Prompt:
    declined = {"decision": "decline"}
    cancelled = {"decision": "cancel"}
    return Prompt(
        body="\n\n".join(lines),
        choices=(
            *accepts,
            Choice(LABEL_DECLINE, declined),
            Choice(LABEL_CANCEL, cancelled),
        ),
        declined=declined,
        cancelled=cancelled,
    )


def _add_reason(lines: List[str], params: Mapping[str, Any]) -> None:
    if params.get("reason"):
        lines.append(f"**Reason:** {defuse_option_tags(str(params['reason']))}")


def _bullets(lines: Iterable[str]) -> str:
    return "\n".join(f"- {line}" for line in lines)


def script_of(command: str | Sequence[str]) -> str:
    """The command inside the ``zsh -lc '…'`` that Codex runs it in."""
    if isinstance(command, str):
        try:
            words = shlex.split(command)
        except ValueError:
            return command
        whole = command
    else:
        words = [str(word) for word in command]
        whole = shlex.join(words)
    if len(words) == 3 and words[1] in ("-lc", "-c"):
        shell = words[0].rsplit("/", 1)[-1]
        if shell in ("bash", "sh", "zsh"):
            return words[2]
    return whole


def one_line(text: str, limit: int = 80) -> str:
    text = " ".join(defuse_option_tags(text).split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def defuse_option_tags(text: str) -> str:
    return re.sub(r"(options)\]", r"\1 ]", text, flags=re.IGNORECASE)


def fenced(text: str, language: str) -> str:
    if len(text) > _TEXT_CHARS:
        text = f"{text[:_TEXT_CHARS]}\n… {len(text) - _TEXT_CHARS} more characters"
    fence = "```"
    while fence in text:
        fence += "`"
    return f"{fence}{language}\n{defuse_option_tags(text)}\n{fence}"
