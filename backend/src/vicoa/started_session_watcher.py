"""Tells a session what became of the ones it started.

A session waits on another from the moment it writes to it until that one
writes back or its turn ends. While it waits, and only then, this posts a
message into it when the other's turn ends, when it asks something, fails, runs
into a usage limit, or loses its agent or its machine. An idle session going
offline, or one the user is chatting with, wakes nobody.

It runs next to the starter's agent, inside its runner, and is fed by the
runner's WebSocket client: the server puts that connection in the room of every
session this one started. The messages go through the server like any other
session's (``protocol/session_messages.py``) and come back to the agent as user
messages, queued behind a running turn. Each has an ``event_key`` naming what
happened, so a restart or a second connection repeats nothing.
"""

from __future__ import annotations

import logging
import queue
import shlex
import threading
import time
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from integrations.headless.control_command import parse_control_command
from integrations.headless.usage import project_rate_limited_until
from protocol.prompt_options import prompt_options, without_options
from protocol.self_archive import SELF_ARCHIVED
from protocol.session_messages import (
    AGENT_STOPPED,
    ANSWERS,
    ASKS,
    FAILED,
    FROM_SESSION_ID,
    INTERRUPTED,
    KILLED,
    LIMIT_OVER,
    OFFLINE,
    RATE_LIMITED,
    RECOVERED,
    SESSION_EVENT,
    TURN_ENDED,
    WAIT_ENDING_EVENTS,
)
from protocol.started_sessions import (
    OPEN_PROMPT,
    RUNNER_EXITED,
    START_ERROR,
    STOPPED_WITH_STARTER_AT,
    WAITING_ON_SESSIONS,
)
from vicoa.sdk.client import VicoaClient
from vicoa.sdk.exceptions import APIError, AuthenticationError

logger = logging.getLogger(__name__)

#: A turn that ends with more messages queued starts the next one at once.
SETTLE_SECONDS = 4.0
#: An idle session that wrote nothing since it was asked may not have got to
#: the message yet: its agent is still coming up.
NO_REPLY_SECONDS = 60.0
#: A laptop that wakes brings its sessions back one by one, so what the server
#: says about the others right after a connect is about to change.
LIVENESS_GRACE_SECONDS = 60.0
RETRY_SECONDS = 15.0
_TICK_SECONDS = 2.0

#: Opening an idle session in the app marks it reviewed.
_IDLE_STATUSES = frozenset({"AWAITING_INPUT", "REVIEWED"})
_CLOSED_STATUSES = frozenset({"COMPLETED", "FAILED", "KILLED"})

_REPLY_CHARS = 500
_PROMPT_CHARS = 2000

_CLIENT_ERRORS_WORTH_A_RETRY = frozenset({408, 429})


@dataclass(frozen=True)
class _Event:
    kind: str
    occurrence: str
    text: str
    detail: str = ""


@dataclass
class _Started:
    id: str
    row: Mapping[str, Any] = field(default_factory=dict)
    asked_at: datetime | None = None
    awaited: bool = False
    agent_messages: deque[Mapping[str, Any]] = field(
        default_factory=lambda: deque(maxlen=8)
    )
    #: When it was seen to go idle, to ask something, or to close.
    stopped_at: float = 0.0
    stopped_by_user: bool = False
    #: When the usage limit its starter was told about is over.
    limited_until: datetime | None = None
    #: The offline or stopped event its starter was told of, until it is back.
    away: _Event | None = None
    retry_at: float = 0.0

    @property
    def status(self) -> str:
        return str(self.row.get("status") or "")

    @property
    def is_idle(self) -> bool:
        return self.status in _IDLE_STATUSES

    @property
    def is_closed(self) -> bool:
        return self.status in _CLOSED_STATUSES

    @property
    def metadata(self) -> Mapping[str, Any]:
        metadata = self.row.get("instance_metadata")
        return metadata if isinstance(metadata, Mapping) else {}

    @property
    def open_prompt(self) -> str | None:
        if not self.is_idle:
            return None
        prompt = self.metadata.get(OPEN_PROMPT)
        return prompt if isinstance(prompt, str) else None

    @property
    def last_message(self) -> Mapping[str, Any] | None:
        return self.agent_messages[-1] if self.agent_messages else None

    def see_row(self, row: Mapping[str, Any], now: float) -> None:
        was_idle, was_closed = self.is_idle, self.is_closed
        prompt_before = self.open_prompt
        self.row = row
        if stopped_at := _time(self.metadata.get(STOPPED_WITH_STARTER_AT)):
            self.heard(stopped_at)
        if self.is_idle:
            if not was_idle or prompt_before != self.open_prompt:
                self.stopped_at = now
        elif self.is_closed:
            if not was_closed:
                self.stopped_at = now
        elif self.status == "ACTIVE" and was_idle:
            self.limited_until = None
            if prompt_before is None:
                self.stopped_by_user = False

    def see_user_message(self, message: Mapping[str, Any], starter_id: str) -> None:
        metadata = _metadata(message)
        control = parse_control_command(str(message.get("content") or ""))
        if control is not None:
            if control["setting"] == "interrupt" and FROM_SESSION_ID not in metadata:
                self.stopped_by_user = True
            return
        if ANSWERS in metadata:
            return
        self.stopped_by_user = False
        written_at = _time(message.get("created_at"))
        if _is(metadata.get(FROM_SESSION_ID), starter_id) and (
            self.asked_at is None or (written_at and written_at > self.asked_at)
        ):
            self.asked_at = written_at
            self.awaited = True
            self.away = None
            self.limited_until = None

    def heard(self, at: datetime | None) -> None:
        if self.asked_at is None or at is None or at >= self.asked_at:
            self.awaited = False

    def owed(self, now: float, *, liveness_known: bool) -> _Event | None:
        """May repeat an event; ``_tell`` drops one it has posted."""
        if not self.awaited:
            return None
        if self.is_closed:
            # What the agent wrote last can arrive just after its row closes.
            if now < self.stopped_at + SETTLE_SECONDS:
                return None
            return self._closing()
        if liveness_known and (connection := self._connection_event()) is not None:
            return connection
        if not self.is_idle or now < self.stopped_at + SETTLE_SECONDS:
            return None
        if self.open_prompt is not None:
            return self._asks(self.open_prompt)
        if self.metadata.get(WAITING_ON_SESSIONS):
            return None
        if self.stopped_by_user:
            return _Event(
                INTERRUPTED,
                self._turn_key,
                "The user stopped it. Don't restart it unless they ask.",
            )
        if (limit := self._limit_event(now)) is not None:
            return limit
        if not self._has_replied() and now < self.stopped_at + NO_REPLY_SECONDS:
            return None
        return self._turn_end()

    def told(self, event: _Event) -> None:
        if event.kind in WAIT_ENDING_EVENTS:
            self.awaited = False
        elif event.kind in (OFFLINE, AGENT_STOPPED):
            self.away = event
        elif event.kind == RECOVERED:
            self.away = None

    @property
    def _turn_key(self) -> str:
        """Names its last turn: what the starter asked, and where it got to."""
        asked = int(self.asked_at.timestamp() * 1000) if self.asked_at else 0
        return f"{(self.last_message or {}).get('id')}:{asked}"

    def _has_replied(self) -> bool:
        written_at = _time((self.last_message or {}).get("created_at"))
        return written_at is not None and (
            self.asked_at is None or written_at >= self.asked_at
        )

    def _closing(self) -> _Event | None:
        if self.status == "FAILED":
            reason = self.metadata.get(START_ERROR)
            return _Event(
                FAILED,
                self._turn_key,
                f"It failed: {reason}" if reason else "It failed.",
                detail=str(reason or ""),
            )
        if self.status == "KILLED":
            return _Event(KILLED, self._turn_key, "It was killed.")
        if self.metadata.get(SELF_ARCHIVED):
            return self._turn_end()
        if self.metadata.get(RUNNER_EXITED):
            return _Event(
                FAILED,
                self._turn_key,
                f"Its agent exited, and that closed it. {self._last_reply()}",
                detail=self._reply_start(),
            )
        # One a person archived is no longer the starter's concern.
        return None

    def _turn_end(self) -> _Event:
        reply = self._last_reply()
        return _Event(
            TURN_ENDED,
            self._turn_key,
            f"Its turn is over and it sent you no message. {reply}",
            detail=self._reply_start(),
        )

    def _reply_start(self) -> str:
        if not self._has_replied():
            return ""
        return _start_of(_plain(self.last_message), _REPLY_CHARS)

    def _last_reply(self) -> str:
        if not self._has_replied():
            return "It wrote no reply."
        shown = self._reply_start()
        rest = (
            f"\n\nThe rest: vicoa session get {self.id} --limit 1"
            if shown != _plain(self.last_message)
            else ""
        )
        return f"Its last reply:\n\n{shown}{rest}"

    def _limit_event(self, now: float) -> _Event | None:
        """What to say of a turn that a full usage window ended."""
        if self.limited_until is None:
            until = project_rate_limited_until(self.metadata.get("usage"))
            last = _time((self.last_message or {}).get("created_at"))
            began = max(filter(None, (self.asked_at, last)), default=None)
            if until is None or (began is not None and until <= began):
                return None
            self.limited_until = until
        until = self.limited_until
        # The providers move a window's reset by seconds from one report to the
        # next.
        occurrence = until.replace(second=0, microsecond=0).isoformat()
        if now >= until.timestamp():
            return _Event(
                LIMIT_OVER,
                occurrence,
                "Its usage limit has reset. Send it a message to continue.",
            )
        resets_at = f"{until.astimezone():%Y-%m-%d %H:%M %Z}"
        return _Event(
            RATE_LIMITED,
            occurrence,
            "Its turn ended at a usage limit, so its work may be unfinished. The "
            f"limit resets at {resets_at}; you will be told then. {self._last_reply()}",
            detail=f"The limit resets at {resets_at}.\n\n{self._reply_start()}".strip(),
        )

    def _connection_event(self) -> _Event | None:
        live_state = self.row.get("live_state")
        # Silence is only news from a session that was in the middle of something.
        busy = self.status == "ACTIVE" or self.open_prompt is not None
        since = str(self.row.get("last_heartbeat_at"))
        away = self.away.kind if self.away else None
        if live_state == "live" and busy and self.away is not None:
            return _Event(
                RECOVERED,
                self.away.occurrence,
                "Back online. Don't start a replacement.",
            )
        if live_state == "machine_offline" and busy and away is None:
            return _Event(
                OFFLINE,
                since,
                "Its machine is offline. You will be told if it comes back.",
            )
        if (
            live_state == "agent_stopped"
            and (busy or self.status == "STARTING")
            and away != AGENT_STOPPED
        ):
            return _Event(
                AGENT_STOPPED,
                since,
                "Its agent stopped before finishing. Send it a message to start "
                "it again with its conversation intact.",
            )
        return None

    def _asks(self, prompt_id: str) -> _Event:
        prompt = next(
            (m for m in self.agent_messages if _is(m.get("id"), prompt_id)), None
        )
        questions = _questions(prompt)
        asked, options = _asked(prompt, questions)
        return _Event(
            ASKS,
            prompt_id,
            _asks_text(self.id, prompt_id, asked, options, len(questions)),
            detail=asked,
        )


def _asked(
    prompt: Mapping[str, Any] | None, questions: list[Mapping[str, Any]]
) -> tuple[str, list[str]]:
    """The question as asked, and the answers it offers."""
    if questions:
        asked = "\n\n".join(_question_text(question) for question in questions)
        options = [
            label
            for option in questions[0].get("options") or []
            if (label := str(option.get("label") or ""))
        ]
    else:
        content = str((prompt or {}).get("content") or "")
        options = prompt_options(content)
        asked = _start_of(without_options(content), _PROMPT_CHARS)
        if options:
            asked += "\n\nOptions:\n" + "\n".join(f"- {option}" for option in options)
    return asked.strip(), options


def _asks_text(
    session_id: str,
    prompt_id: str,
    asked: str,
    options: list[str],
    question_count: int,
) -> str:
    answer = _shell_quoted(options[0]) if options else '"<your answer>"'
    lines = [
        "It is waiting for an answer:",
        "",
        asked or f"(read it with: vicoa session get {session_id})",
        "",
        "To answer, for example:",
        f"vicoa session message {session_id} --answer {prompt_id} {answer}",
        "",
    ]
    if question_count > 1:
        lines.append(
            "That answers the first question and leaves the others blank; put "
            "anything else it needs in the same text."
        )
    lines.append("The user was asked too. The first answer counts.")
    return "\n".join(lines)


def _questions(prompt: Mapping[str, Any] | None) -> list[Mapping[str, Any]]:
    asked = _metadata(prompt or {}).get("ask_user_question")
    questions = asked.get("questions") if isinstance(asked, Mapping) else None
    return [q for q in questions or [] if isinstance(q, Mapping)]


def _question_text(question: Mapping[str, Any]) -> str:
    lines = [str(question.get("question") or "")]
    for option in question.get("options") or []:
        description = option.get("description")
        lines.append(
            f"- {option.get('label')}" + (f": {description}" if description else "")
        )
    return "\n".join(lines)


def _shell_quoted(text: str) -> str:
    return shlex.quote(text) if set(text) & set('"$`\\!') else f'"{text}"'


def _plain(message: Mapping[str, Any] | None) -> str:
    return without_options(str((message or {}).get("content") or "")).strip()


def _start_of(text: str, limit: int) -> str:
    return text if len(text) <= limit else f"{text[:limit].rstrip()}…"


def _metadata(message: Mapping[str, Any]) -> Mapping[str, Any]:
    metadata = message.get("message_metadata")
    return metadata if isinstance(metadata, Mapping) else {}


def _is(raw_id: object, other_id: str) -> bool:
    return str(raw_id).lower() == other_id.lower()


def _time(raw: object) -> datetime | None:
    if not isinstance(raw, str):
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


class StartedSessionWatcher:
    """Follows the sessions ``session_id`` started and posts it their events.

    ``connected``, ``on_other_session_frame`` and ``on_own_message`` are called
    on the WebSocket reader's thread and only queue: everything else, HTTP
    included, happens on a thread of its own, started the first time there is
    something to follow.
    """

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        session_id: str,
        client: VicoaClient | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._base_url = base_url
        self._api_key = api_key
        self._session_id = session_id
        self._client = client
        self._clock = clock
        self._inbox: queue.SimpleQueue[Callable[[], None] | None] = queue.SimpleQueue()
        self._thread: threading.Thread | None = None
        self._sessions: dict[str, _Started] = {}
        self._told: set[str] = set()
        #: Heard of, but not among the ones the server lists as started here.
        self._not_started_here: set[str] = set()
        self._reload_at: float | None = None
        self._liveness_known_from = 0.0

    def connected(self, *, has_started: bool | None) -> None:
        """``has_started`` is ``None`` from a server that doesn't follow them."""
        if has_started:
            self._do(self._on_connected)

    def on_other_session_frame(self, body: dict[str, Any]) -> None:
        self._do(lambda: self._on_frame(body))

    def on_own_message(self, body: dict[str, Any]) -> None:
        if self._thread is not None and FROM_SESSION_ID in _metadata(body):
            self._do(lambda: self._on_own_message(body))

    def stop(self) -> None:
        self._inbox.put(None)

    def _do(self, step: Callable[[], None]) -> None:
        self._inbox.put(step)
        if self._thread is None:
            self._thread = threading.Thread(
                target=self._run,
                name=f"started-sessions-{self._session_id[:8]}",
                daemon=True,
            )
            self._thread.start()

    def _run(self) -> None:
        while True:
            try:
                step = self._inbox.get(
                    timeout=_TICK_SECONDS if self._needs_ticks() else None
                )
            except queue.Empty:
                step = self._tell_what_is_owed
            if step is None:
                return
            try:
                step()
                if self._inbox.empty():
                    self._tell_what_is_owed()
            except AuthenticationError:
                logger.info("Stopped following started sessions: key no longer valid")
                return
            except Exception:
                logger.exception("Following started sessions: a step failed")

    def _needs_ticks(self) -> bool:
        """Whether something can fall due without a frame arriving."""
        return self._reload_at is not None or any(
            session.awaited and session.status != "ACTIVE"
            for session in self._sessions.values()
        )

    def _api(self) -> VicoaClient:
        if self._client is None:
            self._client = VicoaClient(
                api_key=self._api_key, base_url=self._base_url, max_retries=1
            )
        return self._client

    # -- what arrives --------------------------------------------------------

    def _on_connected(self) -> None:
        self._liveness_known_from = self._clock() + LIVENESS_GRACE_SECONDS
        self._load()

    def _load(self) -> None:
        self._reload_at = None
        try:
            listed = self._api().list_started_sessions(self._session_id)
        except AuthenticationError:
            raise
        except Exception as exc:  # noqa: BLE001 - any failure is retried
            logger.warning("Could not read the started sessions: %s", exc)
            self._reload_at = self._clock() + RETRY_SECONDS
            return
        for item in listed:
            row = item["row"]
            session = self._sessions.setdefault(row["id"], _Started(id=row["id"]))
            session.asked_at = _time(item.get("asked_at"))
            session.awaited = item["awaited"]
            message = item.get("last_agent_message")
            if message and not any(
                m["id"] == message["id"] for m in session.agent_messages
            ):
                session.agent_messages.append(message)
            session.see_row(row, self._clock())

    def _on_frame(self, body: dict[str, Any]) -> None:
        about_row = body.get("t") == "instance-update"
        session_id = str(body.get("id" if about_row else "instance_id"))
        session = self._sessions.get(session_id)
        if session is None:
            # The load covers this frame too.
            if session_id not in self._not_started_here:
                self._load()
                if session_id not in self._sessions and self._reload_at is None:
                    self._not_started_here.add(session_id)
            return
        if about_row:
            session.see_row(body, self._clock())
        elif body.get("t") == "new-message":
            if body.get("sender_type") == "USER":
                session.see_user_message(body, self._session_id)
            else:
                session.agent_messages.append(body)

    def _on_own_message(self, body: dict[str, Any]) -> None:
        metadata = _metadata(body)
        session = self._sessions.get(str(metadata[FROM_SESSION_ID]))
        event = metadata.get(SESSION_EVENT)
        if (
            session is not None
            and ANSWERS not in metadata
            and (event is None or event in WAIT_ENDING_EVENTS)
        ):
            session.heard(_time(body.get("created_at")))

    # -- what goes out -------------------------------------------------------

    def _tell_what_is_owed(self) -> None:
        now = self._clock()
        if self._reload_at is not None and now >= self._reload_at:
            self._load()
        liveness_known = now >= self._liveness_known_from
        for session in self._sessions.values():
            if now < session.retry_at:
                continue
            event = session.owed(now, liveness_known=liveness_known)
            if event is not None:
                self._tell(session, event)

    def _tell(self, session: _Started, event: _Event) -> None:
        key = f"{session.id}:{event.kind}:{event.occurrence}"
        if key in self._told:
            return
        try:
            self._api().send_session_message(
                self._session_id,
                from_session_id=session.id,
                content=event.text,
                session_event=event.kind,
                event_detail=event.detail or None,
                event_key=key,
            )
        except AuthenticationError:
            raise
        except Exception as exc:  # noqa: BLE001 - any failure but a refusal is retried
            if not _is_refusal(exc):
                logger.warning(
                    "Could not post %s of %s: %s", event.kind, session.id, exc
                )
                session.retry_at = self._clock() + RETRY_SECONDS
                return
            logger.warning("%s of %s was refused: %s", event.kind, session.id, exc)
        else:
            logger.info("Told this session: %s of %s", event.kind, session.id)
        self._told.add(key)
        session.told(event)


def _is_refusal(exc: Exception) -> bool:
    return (
        isinstance(exc, APIError)
        and 400 <= exc.status_code < 500
        and exc.status_code not in _CLIENT_ERRORS_WORTH_A_RETRY
    )
