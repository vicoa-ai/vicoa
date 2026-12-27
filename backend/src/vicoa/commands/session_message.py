"""``vicoa session message``: write into another session.

Run inside a session it writes as that session (``protocol/session_messages.py``
on what the other agent sees), otherwise, or with ``--as-user``, as the user.
"""

from __future__ import annotations

import json
import sys
from typing import Any
from uuid import uuid4

from protocol.session_messages import format_session_message
from vicoa.commands._api import RequestError, request
from vicoa.commands.instance import (
    _own_session_id,
    _require_session_id,
    _send_user_message,
)

#: FastAPI's own 404, for a route the server doesn't have. Ours name what is
#: missing.
_NO_SUCH_ROUTE = "Not Found"


def read_text(value: str | None) -> str:
    """``-`` is standard input: a report quotes code, and backticks or ``$`` in
    a double-quoted shell argument would run as commands."""
    return (sys.stdin.read() if value == "-" else value or "").strip()


def cmd_message(args, api_key: str) -> int:
    content = read_text(args.text)
    if not content:
        print("Message text is required.", file=sys.stderr)
        return 2
    target_id = _require_session_id(args.session_id)
    own_id = None if args.as_user else _own_session_id()
    if args.answer and own_id is None:
        print(
            "--answer is for a session answering another one's prompt; to answer "
            "as the user, send the option's text without it.",
            file=sys.stderr,
        )
        return 2

    if own_id is None:
        result = _send_user_message(args, api_key, target_id, content)
        outcome = f"Sent message to session {target_id}."
    else:
        body = {
            "from_session_id": own_id,
            "content": content,
            # The client retries a request whose reply was lost.
            "event_key": f"cli:{uuid4()}",
        }
        if args.answer:
            body["answers"] = _require_session_id(args.answer)
        try:
            result = request(
                args,
                api_key,
                "POST",
                f"/api/v1/agent-instances/{target_id}/session-messages",
                json=body,
                raise_on_error=True,
            )
        except RequestError as exc:
            if exc.status_code != 404 or exc.detail != _NO_SUCH_ROUTE:
                print(f"Error: {exc.detail}", file=sys.stderr)
                return 1
            if args.answer:
                print(
                    "This Vicoa server is too old to answer a prompt by its id.",
                    file=sys.stderr,
                )
                return 1
            result = _send_through_older_server(
                args, api_key, target_id, own_id, content
            )
            outcome = f"Sent message to session {target_id}."
        else:
            outcome = _describe(target_id, result)

    print(json.dumps(result, indent=2) if args.json else outcome)
    return 0


def _describe(target_id: str, result: dict[str, Any]) -> str:
    status = result.get("status")
    if status == "stored":
        return (
            f"Stored, not delivered: {result.get('detail') or 'nothing reads it now'}."
        )
    if status == "resumed":
        return f"Session {target_id} was stopped; it is starting again to read this."
    prompt_id = result.get("open_prompt_id")
    if prompt_id:
        return (
            f"Queued, not an answer: session {target_id} is waiting on a prompt, "
            "and reads this only after the prompt is answered.\n"
            f"See the prompt: vicoa session get {target_id}\n"
            f"Answer it: vicoa session message {target_id} --answer {prompt_id} "
            '"<one of its options>"'
        )
    return f"Delivered to session {target_id}."


def _send_through_older_server(
    args, api_key: str, target_id: str, own_id: str, content: str
) -> dict[str, Any]:
    print(
        "This Vicoa server doesn't know messages between sessions; sending it as "
        "a user message that names this session.",
        file=sys.stderr,
    )
    own = request(args, api_key, "GET", f"/api/v1/agent-instances/{own_id}")
    title = own.get("name") if isinstance(own, dict) else None
    return _send_user_message(
        args, api_key, target_id, format_session_message(own_id, title, content)
    )
