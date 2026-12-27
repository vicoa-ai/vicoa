"""Messages one agent session sends to another.

Such a message is stored as an ordinary user message, so every runner, client
and catch-up path delivers it unchanged. Two things mark it:

* Its ``message_metadata`` carries the keys below. The server writes them;
  clients read them to draw the message as another session's, not the user's.
* Its content opens with a header line naming the sender, for the agent that
  reads it and for clients that don't know the metadata::

      [From agent session "Review the plan" (<session id>)]
      <body>

The answer to a prompt (``ANSWERS``) is the one session message without a
header: runners compare its text with the prompt's option labels. So a header
also means "this is not a reply to anything", and a runner holding an open
prompt must queue the message rather than take it as the answer.
"""

import re
from typing import Final, NamedTuple

FROM_SESSION_ID: Final = "from_session_id"
FROM_SESSION_TITLE: Final = "from_session_title"
#: Its agent type's name, for its logo. Kept with the message: clients list open
#: sessions only, and the sender may be closed by the time this is read.
FROM_SESSION_AGENT: Final = "from_session_agent"
#: True when the sender started the session it writes to: what it sends is what
#: to do, where anything else is word of how something went.
FROM_STARTER: Final = "from_starter"
#: One of the ``SESSION_EVENTS``; absent on a message a session wrote.
SESSION_EVENT: Final = "session_event"
#: What a person reading along needs of an event: the reply, the question, the
#: reason. The content says the same to the agent, with how to act on it.
EVENT_DETAIL: Final = "session_event_detail"
#: Names one delivery: a second message with the same key is dropped.
EVENT_KEY: Final = "event_key"
#: Id of the prompt message this one answers.
ANSWERS: Final = "answers"

TURN_ENDED: Final = "turn_ended"
ASKS: Final = "asks"
INTERRUPTED: Final = "interrupted"
RATE_LIMITED: Final = "rate_limited"
LIMIT_OVER: Final = "limit_over"
FAILED: Final = "failed"
KILLED: Final = "killed"
OFFLINE: Final = "offline"
AGENT_STOPPED: Final = "agent_stopped"
RECOVERED: Final = "recovered"

SESSION_EVENTS: Final = frozenset(
    {
        TURN_ENDED,
        ASKS,
        INTERRUPTED,
        RATE_LIMITED,
        LIMIT_OVER,
        FAILED,
        KILLED,
        OFFLINE,
        AGENT_STOPPED,
        RECOVERED,
    }
)

#: After one of these the starter is owed nothing until it writes again.
WAIT_ENDING_EVENTS: Final = frozenset({TURN_ENDED, INTERRUPTED, FAILED, KILLED})

_TITLE_MAX_CHARS = 120

_HEADER = re.compile(
    r"\A\[From agent session (?:\"(?P<title>[^\n]*)\" )?"
    r"\((?P<id>[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})\)\]"
    r"(?:\n|\Z)"
)


class SessionHeader(NamedTuple):
    session_id: str
    title: str | None
    body: str


def session_header_title(title: str | None) -> str | None:
    flat = " ".join((title or "").split())
    if len(flat) > _TITLE_MAX_CHARS:
        flat = f"{flat[: _TITLE_MAX_CHARS - 1].rstrip()}…"
    return flat or None


def format_session_message(session_id: str, title: str | None, body: str) -> str:
    shown = session_header_title(title)
    name = f'"{shown}" ' if shown else ""
    return f"[From agent session {name}({session_id})]\n{body}"


def parse_session_message(content: str | None) -> SessionHeader | None:
    match = _HEADER.match(content or "")
    if match is None:
        return None
    return SessionHeader(
        session_id=match["id"], title=match["title"], body=match.string[match.end() :]
    )


def has_session_header(content: str | None) -> bool:
    return _HEADER.match(content or "") is not None
