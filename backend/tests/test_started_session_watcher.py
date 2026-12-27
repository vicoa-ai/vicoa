"""What a session hears about the ones it started, and when it hears nothing."""

from __future__ import annotations

import json
import threading
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

import pytest

from vicoa import started_session_watcher
from vicoa.sdk.exceptions import APIError
from vicoa.started_session_watcher import (
    LIVENESS_GRACE_SECONDS,
    NO_REPLY_SECONDS,
    RETRY_SECONDS,
    SETTLE_SECONDS,
    StartedSessionWatcher,
)

ME = "00000000-0000-4000-8000-00000000000a"
CHILD = "00000000-0000-4000-8000-00000000000b"
PROMPT = "00000000-0000-4000-8000-00000000000c"
START = datetime(2026, 1, 5, 9, 0, tzinfo=timezone.utc).timestamp()


def _iso(at: float) -> str:
    return datetime.fromtimestamp(at, timezone.utc).isoformat().replace("+00:00", "Z")


class FakeServer:
    def __init__(self) -> None:
        self.sessions: list[dict[str, Any]] = []
        self.loads = 0
        self.fail_with: Exception | None = None
        self.posted: list[dict[str, Any]] = []

    def list_started_sessions(self, session_id: str) -> list[dict[str, Any]]:
        assert session_id == ME
        self.loads += 1
        if self.fail_with is not None:
            raise self.fail_with
        return self.sessions

    def send_session_message(
        self,
        session_id: str,
        *,
        from_session_id: str,
        content: str,
        event_key: str,
        session_event: str,
        event_detail: str | None,
    ) -> dict[str, Any]:
        assert session_id == ME
        if self.fail_with is not None:
            raise self.fail_with
        self.posted.append(
            {
                "from": from_session_id,
                "event": session_event,
                "text": content,
                "detail": event_detail,
                "key": event_key,
            }
        )
        return {}


class Inline(StartedSessionWatcher):
    """Runs each step where it is called instead of on the watcher's thread."""

    def _do(self, step: Callable[[], None]) -> None:
        self._thread = threading.current_thread()
        step()


class World:
    """One started session, and the frames the starter's runner gets of it."""

    def __init__(self) -> None:
        self.now = START
        self.server = FakeServer()
        self.row: dict[str, Any] = {
            "t": "instance-update",
            "id": CHILD,
            "status": "ACTIVE",
            "live_state": "live",
            "last_heartbeat_at": _iso(START),
            "instance_metadata": {},
        }
        self.watcher = self.new_watcher()

    def new_watcher(self) -> StartedSessionWatcher:
        client: Any = self.server
        return Inline(
            base_url="https://agents.example",
            api_key="k",
            session_id=ME,
            client=client,
            clock=lambda: self.now,
        )

    def listed(
        self, *, awaited: bool, reply: dict[str, Any] | None = None, **row: Any
    ) -> None:
        self.row.update(row)
        self.server.sessions = [
            {
                "row": dict(self.row),
                "awaited": awaited,
                "asked_at": _iso(START),
                "last_agent_message": reply,
            }
        ]

    def connect(self) -> None:
        self.watcher.connected(has_started=True)

    def frame(self, **row: Any) -> None:
        self.row.update(row)
        self.watcher.on_other_session_frame(dict(self.row))

    def message(
        self,
        text: str,
        *,
        sender: str = "AGENT",
        id: str = "m1",
        **metadata: Any,
    ) -> dict[str, Any]:
        self.now += 1
        body = {
            "t": "new-message",
            "id": id,
            "instance_id": CHILD,
            "sender_type": sender,
            "content": text,
            "created_at": _iso(self.now),
            "message_metadata": metadata or None,
        }
        self.watcher.on_other_session_frame(body)
        return body

    def ask(self, text: str = "Next step") -> None:
        self.message(text, sender="USER", from_session_id=ME)

    def report(self, text: str = "Done") -> None:
        self.now += 1
        self.watcher.on_own_message(
            {
                "sender_type": "USER",
                "content": text,
                "created_at": _iso(self.now),
                "message_metadata": {"from_session_id": CHILD},
            }
        )

    def wait(self, seconds: float = SETTLE_SECONDS) -> list[str]:
        """The events posted once this much time has gone by."""
        before = len(self.server.posted)
        self.now += seconds
        self.watcher._tell_what_is_owed()
        return [post["event"] for post in self.server.posted[before:]]

    @property
    def last_text(self) -> str:
        return self.server.posted[-1]["text"]

    @property
    def last_detail(self) -> str | None:
        return self.server.posted[-1]["detail"]


@pytest.fixture
def world() -> World:
    """A session at work on what its starter asked."""
    world = World()
    world.listed(awaited=True)
    world.connect()
    world.now += LIVENESS_GRACE_SECONDS
    assert world.wait(0) == []
    return world


class TestTurnEnd:
    def test_a_turn_that_ends_without_a_message_is_told_once(
        self, world: World
    ) -> None:
        world.message("All tests pass.")
        world.frame(status="AWAITING_INPUT")

        assert world.wait(1) == []
        assert world.wait() == ["turn_ended"]
        assert "All tests pass." in world.last_text
        assert world.last_detail == "All tests pass."
        assert world.server.posted[0]["from"] == CHILD

        world.frame()
        assert world.wait(600) == []

    def test_the_user_reading_it_first_changes_nothing(self, world: World) -> None:
        world.message("All tests pass.")
        world.frame(status="AWAITING_INPUT")
        world.wait(3)
        world.frame(status="REVIEWED")
        assert world.wait(2) == ["turn_ended"]

        world.frame(status="AWAITING_INPUT")
        assert world.wait() == []

    def test_a_long_reply_is_cut_and_says_where_the_rest_is(self, world: World) -> None:
        world.message("x" * 2000)
        world.frame(status="AWAITING_INPUT")
        world.wait()
        assert "x" * 500 + "…" in world.last_text
        assert "x" * 501 not in world.last_text
        assert f"vicoa session get {CHILD}" in world.last_text

    def test_nothing_when_it_has_sent_a_message(self, world: World) -> None:
        world.report()
        world.message("I told the other session.")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == []

    def test_a_queued_message_starting_the_next_turn_is_no_turn_end(
        self, world: World
    ) -> None:
        world.message("First part.")
        world.frame(status="AWAITING_INPUT")
        world.wait(1)
        world.frame(status="ACTIVE")
        assert world.wait() == []

    def test_a_session_still_coming_up_is_not_one_that_finished(
        self, world: World
    ) -> None:
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == []
        assert world.wait(NO_REPLY_SECONDS) == ["turn_ended"]
        assert "It wrote no reply." in world.last_text
        assert world.last_detail is None

    def test_nothing_while_it_waits_on_sessions_of_its_own(self, world: World) -> None:
        world.message("Handed out the work.")
        waiting = {"waiting_on_sessions": True}
        world.frame(status="AWAITING_INPUT", instance_metadata=waiting)
        assert world.wait(600) == []

        world.frame(status="ACTIVE", instance_metadata={})
        world.message("All of it is in.", id="m2")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == ["turn_ended"]

    def test_the_user_stopped_it(self, world: World) -> None:
        interrupt = json.dumps({"type": "control", "setting": "interrupt"})
        world.message(interrupt, sender="USER")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == ["interrupted"]
        assert "The user stopped it" in world.last_text

    def test_the_user_stopped_both(self, world: World) -> None:
        stopped = {"stopped_with_starter_at": _iso(world.now)}
        interrupt = json.dumps({"type": "control", "setting": "interrupt"})
        world.message(interrupt, sender="USER")
        world.frame(instance_metadata=stopped)
        world.message("Stopped.")
        world.frame(status="AWAITING_INPUT")
        assert world.wait(600) == []

        # Asked again, it is waited for again.
        world.ask()
        world.frame(status="ACTIVE")
        world.message("Done.", id="m2")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == ["turn_ended"]

    def test_it_archived_itself(self, world: World) -> None:
        world.message("Done, archiving.")
        world.frame(status="COMPLETED", instance_metadata={"self_archived": True})
        assert world.wait() == ["turn_ended"]

    def test_its_agent_exited(self, world: World) -> None:
        world.frame(status="COMPLETED", instance_metadata={"runner_exited": True})
        assert world.wait(0) == []
        # Its last words come after its row has closed.
        world.message("Codex exited unexpectedly")
        assert world.wait() == ["failed"]
        assert "Codex exited unexpectedly" in world.last_text
        assert world.last_detail == "Codex exited unexpectedly"

    @pytest.mark.parametrize("status", ["COMPLETED", "DELETED"])
    def test_nothing_when_the_user_closed_it(self, world: World, status: str) -> None:
        world.message("Half way.")
        world.frame(status=status)
        assert world.wait(600) == []


class TestWaiting:
    """Only the starter's own message makes it wait again."""

    @pytest.fixture(autouse=True)
    def _finished(self, world: World) -> None:
        world.message("Done.")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == ["turn_ended"]

    def test_an_idle_session_going_offline_is_no_news(self, world: World) -> None:
        for live_state in ("machine_offline", "agent_stopped", "live"):
            world.frame(live_state=live_state)
            assert world.wait() == []

    def test_the_user_chatting_with_it_is_no_news(self, world: World) -> None:
        world.message("One more thing", sender="USER")
        world.frame(status="ACTIVE")
        world.message("Sure.", id="m2")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == []

    def test_writing_to_it_again_is_told_once_more(self, world: World) -> None:
        world.ask()
        world.frame(status="ACTIVE")
        world.message("Second part done.", id="m2")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == ["turn_ended"]
        assert "Second part done." in world.last_text
        keys = [post["key"] for post in world.server.posted]
        assert len(set(keys)) == 2

    def test_a_report_from_before_the_question_does_not_answer_it(
        self, world: World
    ) -> None:
        early = world.now
        world.ask()
        asked = world.now
        world.now = early - 1
        world.report()
        world.now = asked
        world.frame(status="ACTIVE")
        world.message("Second part done.", id="m2")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == ["turn_ended"]


class TestPrompts:
    def test_a_permission_prompt(self, world: World) -> None:
        world.message(
            "Run `rm -r build`?\n[OPTIONS]\n1. Allow once\n2. Deny\n[/OPTIONS]",
            id=PROMPT,
        )
        world.frame(status="AWAITING_INPUT", instance_metadata={"open_prompt": PROMPT})
        assert world.wait() == ["asks"]
        assert "Run `rm -r build`?" in world.last_text
        assert "- Deny" in world.last_text
        assert (
            f'vicoa session message {CHILD} --answer {PROMPT} "Allow once"'
            in world.last_text
        )
        assert (
            world.last_detail == "Run `rm -r build`?\n\nOptions:\n- Allow once\n- Deny"
        )
        assert world.wait(600) == []

        world.frame(status="ACTIVE", instance_metadata={})
        world.message("Removed.", id="m2")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == ["turn_ended"]

    def test_a_question_of_several_parts(self, world: World) -> None:
        def question(text: str, *labels: str) -> dict[str, Any]:
            options = [{"label": label, "description": "why"} for label in labels]
            return {"question": text, "options": options}

        world.message(
            "Asks",
            id=PROMPT,
            ask_user_question={
                "questions": [
                    question("Which port?", 'The "usual" one', "8080"),
                    question("Which host?", "local"),
                ]
            },
        )
        world.frame(status="AWAITING_INPUT", instance_metadata={"open_prompt": PROMPT})
        assert world.wait() == ["asks"]
        text = world.last_text
        assert "Which port?" in text and "Which host?" in text
        assert "- 8080: why" in text
        assert f"--answer {PROMPT} 'The \"usual\" one'" in text
        assert "leaves the others blank" in text

    def test_its_agent_going_away_while_it_asks_is_news(self, world: World) -> None:
        world.message("Which one?", id=PROMPT)
        world.frame(status="AWAITING_INPUT", instance_metadata={"open_prompt": PROMPT})
        world.wait()
        world.frame(live_state="agent_stopped")
        assert world.wait(0) == ["agent_stopped"]


class TestUsageLimit:
    def _limited(self, world: World, resets_in: float) -> None:
        window = {"used_pct": 100, "resets_at": _iso(world.now + resets_in)}
        world.frame(
            status="AWAITING_INPUT",
            instance_metadata={"usage": {"limits": {"windows": [window]}}},
        )

    def test_told_at_the_limit_and_again_once_it_is_over(self, world: World) -> None:
        world.message("You've hit your limit.")
        self._limited(world, 3600)
        assert world.wait() == ["rate_limited"]
        assert "You've hit your limit." in world.last_text
        detail = world.last_detail or ""
        assert detail.startswith("The limit resets at ")
        assert detail.endswith("\n\nYou've hit your limit.")
        assert world.wait(1800) == []
        assert world.wait(3600) == ["limit_over"]
        assert world.wait(3600) == []

        world.ask("continue")
        world.frame(status="ACTIVE", instance_metadata={})
        world.message("Finished now.", id="m2")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == ["turn_ended"]

    def test_a_window_that_reset_before_the_turn_is_no_limit(
        self, world: World
    ) -> None:
        world.now += 7200
        world.message("Done.")
        self._limited(world, -3600)
        assert world.wait() == ["turn_ended"]


class TestFailure:
    def test_it_never_came_up(self, world: World) -> None:
        world.frame(
            status="FAILED", instance_metadata={"start_error": "No such folder"}
        )
        assert world.wait() == ["failed"]
        assert "No such folder" in world.last_text
        assert world.last_detail == "No such folder"
        assert world.wait(600) == []

    def test_it_was_killed(self, world: World) -> None:
        world.frame(status="KILLED")
        assert world.wait() == ["killed"]


class TestConnection:
    def test_a_lost_machine_and_its_return(self, world: World) -> None:
        world.frame(live_state="reconnecting")
        assert world.wait() == []
        world.frame(live_state="machine_offline")
        assert world.wait(0) == ["offline"]
        world.frame(live_state="machine_offline")
        assert world.wait(600) == []
        world.frame(live_state="live")
        assert world.wait(0) == ["recovered"]
        assert world.wait(600) == []

    def test_the_machine_is_back_but_the_agent_is_not(self, world: World) -> None:
        world.frame(live_state="machine_offline")
        world.wait(0)
        world.frame(live_state="agent_stopped")
        assert world.wait(0) == ["agent_stopped"]

    def test_a_row_that_says_nothing_of_the_connection(self, world: World) -> None:
        world.frame(live_state="machine_offline")
        world.wait(0)
        world.frame(live_state=None)
        assert world.wait(0) == []

    def test_what_the_first_minute_after_a_connect_says_is_ignored(
        self, world: World
    ) -> None:
        world.listed(awaited=True, live_state="machine_offline")
        world.connect()
        assert world.wait(LIVENESS_GRACE_SECONDS / 2) == []
        world.frame(live_state="live")
        assert world.wait(LIVENESS_GRACE_SECONDS) == []


class TestStarting:
    def test_a_restart_posts_what_is_owed_once(self) -> None:
        world = World()
        reply = {"id": "m1", "content": "Done.", "created_at": _iso(START + 5)}
        world.listed(awaited=True, reply=reply, status="AWAITING_INPUT")
        world.connect()
        assert world.wait() == ["turn_ended"]

        world.watcher = world.new_watcher()
        world.connect()
        world.wait()
        first, again = world.server.posted
        assert first["key"] == again["key"]

    def test_nothing_owed_nothing_posted(self) -> None:
        world = World()
        world.listed(awaited=False, status="AWAITING_INPUT")
        world.connect()
        assert world.wait(600) == []

    @pytest.mark.parametrize("has_started", [None, False])
    def test_a_server_that_reports_none_is_not_asked(
        self, has_started: bool | None
    ) -> None:
        world = World()
        world.watcher.connected(has_started=has_started)
        world.report()
        assert world.wait(600) == []
        assert world.server.loads == 0

    def test_a_session_started_later_is_picked_up_from_its_first_frame(self) -> None:
        world = World()
        world.watcher.connected(has_started=False)
        world.listed(awaited=True, status="STARTING")
        world.frame()
        world.message("Done.")
        world.frame(status="AWAITING_INPUT")
        assert world.wait() == ["turn_ended"]
        assert world.server.loads == 1

    def test_a_session_it_did_not_start_is_looked_up_once(self) -> None:
        world = World()
        world.frame(status="AWAITING_INPUT")
        world.frame()
        assert world.wait(600) == []
        assert world.server.loads == 1


class TestServerTrouble:
    def test_a_failed_post_is_tried_again(self, world: World) -> None:
        world.message("Done.")
        world.frame(status="AWAITING_INPUT")
        world.server.fail_with = APIError(503, "unavailable")
        assert world.wait() == []
        world.server.fail_with = None
        assert world.wait(1) == []
        assert world.wait(RETRY_SECONDS) == ["turn_ended"]

    def test_a_refused_post_is_not(self, world: World) -> None:
        world.message("Done.")
        world.frame(status="AWAITING_INPUT")
        world.server.fail_with = APIError(404, "Session not found")
        world.wait()
        world.server.fail_with = None
        assert world.wait(RETRY_SECONDS) == []

    def test_a_failed_load_is_tried_again(self) -> None:
        world = World()
        reply = {"id": "m1", "content": "Done.", "created_at": _iso(START + 5)}
        world.listed(awaited=True, reply=reply, status="AWAITING_INPUT")
        world.server.fail_with = APIError(0, "no route to host")
        world.connect()
        assert world.wait() == []
        world.server.fail_with = None
        world.wait(RETRY_SECONDS)
        assert world.wait() == ["turn_ended"]


def test_on_its_own_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(started_session_watcher, "SETTLE_SECONDS", 0.05)
    monkeypatch.setattr(started_session_watcher, "_TICK_SECONDS", 0.02)
    world = World()
    reply = {"id": "m1", "content": "Done.", "created_at": _iso(START + 5)}
    world.listed(awaited=True, reply=reply, status="AWAITING_INPUT")
    posted = threading.Event()
    send = world.server.send_session_message

    def send_and_note(*args: Any, **kwargs: Any) -> dict[str, Any]:
        result = send(*args, **kwargs)
        posted.set()
        return result

    monkeypatch.setattr(world.server, "send_session_message", send_and_note)
    client: Any = world.server
    watcher = StartedSessionWatcher(
        base_url="https://agents.example", api_key="k", session_id=ME, client=client
    )
    watcher.connected(has_started=True)
    assert posted.wait(5)
    watcher.stop()
    assert watcher._thread is not None
    watcher._thread.join(5)
    assert not watcher._thread.is_alive()
    assert [post["event"] for post in world.server.posted] == ["turn_ended"]
