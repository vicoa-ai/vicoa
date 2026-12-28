"""Going through an agent's chats for its memory: when, what is read, what may be
saved, and what the user sees of it."""

import asyncio
from collections.abc import Callable, Iterator
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest

from backend.db.agent_chat_queries import undo_document_change
from protocol.agent_ask import ASK_METHOD, BUSY
from servers import agent_chats, memory_tidy_up
from servers.memory_tidy_up import (
    AnswerRefused,
    TidyUp,
    claim_due_blocking,
    put_off_blocking,
    read_answer,
    save_blocking,
)
from servers.scheduler import memory_tidy_ups as sweep
from servers.scheduler.memory_tidy_ups import MemoryTidyUps
from shared.database import Team, TeamMember
from shared.database.agent_chat_models import AgentChatTidyUp
from shared.database.agent_chats import ensure_chat, take_chat_news
from shared.database.agent_documents import MEMORY, DocumentAuthor
from shared.database.agent_profile_models import AgentProfile
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, AgentType, Machine, Message, User
from shared.websocket.connection_manager import connection_manager
from shared.websocket.rpc import RpcError

# The tidy-up opens sessions of its own.
pytestmark = pytest.mark.committed_db

LONG_AGO = timedelta(hours=3)


@pytest.fixture(autouse=True)
def bound_session(db_session_factory, monkeypatch) -> None:
    for module in (agent_chats, memory_tidy_up):
        monkeypatch.setattr(module, "SessionLocal", db_session_factory)
    monkeypatch.setattr(connection_manager, "broadcast_update", lambda *_: None)


@pytest.fixture
def user(test_db) -> User:
    return test_db.query(User).first()


@pytest.fixture
def machine(test_db, user) -> Machine:
    row = Machine(id=uuid4(), user_id=user.id, display_name="desk")
    test_db.add(row)
    test_db.commit()
    return row


@pytest.fixture
def scout(test_db, user) -> AgentProfile:
    row = AgentProfile(
        user_id=user.id,
        name="Scout",
        agent="claude",
        config={"agent": "claude"},
        system_prompt="Keeps the PR queue short.",
    )
    test_db.add(row)
    test_db.commit()
    return row


@pytest.fixture
def new_chat(test_db, user, machine, scout) -> Callable[..., AgentInstance]:
    def add(**fields: object) -> AgentInstance:
        row = AgentInstance(
            **{
                "id": uuid4(),
                "agent_type_id": test_db.query(AgentType).first().id,
                "user_id": user.id,
                "machine_id": machine.id,
                "agent_profile_id": scout.id,
                "name": "Scout",
                "status": AgentStatus.AWAITING_INPUT,
                "session_config": {"agent": "codex", "model": "gpt-6"},
                **fields,
            }
        )
        test_db.add(row)
        test_db.flush()
        ensure_chat(test_db, user.id, scout).agent_instance_id = row.id
        test_db.flush()
        take_chat_news(test_db, user.id, row.id)
        test_db.commit()
        return row

    return add


@pytest.fixture
def chat(new_chat) -> AgentInstance:
    return new_chat()


@pytest.fixture
def say(test_db) -> Callable[..., datetime]:
    clock = iter(range(10_000))

    def add(
        session: AgentInstance,
        content: str,
        *,
        by: SenderType = SenderType.USER,
        ago: timedelta = LONG_AGO,
        **meta: object,
    ) -> datetime:
        at = datetime.now(timezone.utc) - ago + timedelta(seconds=next(clock))
        test_db.add(
            Message(
                agent_instance_id=session.id,
                sender_type=by,
                content=content,
                message_metadata=meta or None,
                created_at=at,
            )
        )
        test_db.commit()
        return at.replace(tzinfo=None)

    return add


@pytest.fixture
def five(say) -> Callable[..., None]:
    def add(session: AgentInstance, **more: object) -> None:
        for number in range(1, 6):
            say(session, f"point {number}", **more)

    return add


def _claim(machine: Machine) -> TidyUp:
    [tidy_up] = claim_due_blocking([machine.id])
    return tidy_up


def _lines(db, session: AgentInstance) -> list[Message]:
    db.expire_all()
    return (
        db.query(Message)
        .filter(Message.agent_instance_id == session.id)
        .filter(Message.message_metadata.has_key("agent_memory"))
        .order_by(Message.created_at)
        .all()
    )


def _row(db, session: AgentInstance) -> AgentChatTidyUp | None:
    db.expire_all()
    return db.get(AgentChatTidyUp, session.id)


def _remember(db, scout: AgentProfile, content: str) -> None:
    MEMORY.edit(db, scout.id, content, author=DocumentAuthor(user_id=scout.user_id))
    db.commit()


def _memory(db, scout: AgentProfile) -> str:
    db.expire_all()
    return MEMORY.read(db, scout.id).content


class TestWhenItIsDue:
    def test_after_an_hour_without_the_user(self, machine, chat, five):
        five(chat)
        tidy_up = _claim(machine)
        assert tidy_up.session_id == chat.id
        # As the chat runs now, not as the agent is set up.
        assert (tidy_up.agent, tidy_up.model) == ("codex", "gpt-6")

    def test_not_while_the_user_may_still_be_there(self, machine, chat, five, say):
        five(chat)
        say(chat, "one more thing", ago=timedelta(minutes=50))
        assert claim_due_blocking([machine.id]) == []

    def test_a_few_messages_are_kept_for_the_next_time(self, machine, chat, say):
        for number in range(4):
            say(chat, f"point {number}")
        assert claim_due_blocking([machine.id]) == []
        say(chat, "and that")
        assert "point 0" in _claim(machine).prompt

    def test_only_what_the_user_wrote_counts(self, machine, chat, say):
        for number in range(4):
            say(chat, f"point {number}")
        say(chat, "from elsewhere", from_session_id=str(uuid4()))
        say(chat, 'Model → Opus {"type": "control", "setting": "model"}')
        say(chat, "Done.", by=SenderType.AGENT)
        assert claim_due_blocking([machine.id]) == []

    @pytest.mark.parametrize(
        "status", [AgentStatus.ACTIVE, AgentStatus.STARTING, AgentStatus.DELETED]
    )
    def test_not_while_the_agent_is_at_work(self, test_db, machine, chat, five, status):
        five(chat)
        chat.status = status
        test_db.commit()
        assert claim_due_blocking([machine.id]) == []

    def test_not_while_its_plan_is_used_up(self, test_db, machine, chat, five):
        five(chat)
        chat.rate_limited_until = datetime.now(timezone.utc) + timedelta(hours=1)
        test_db.commit()
        assert claim_due_blocking([machine.id]) == []

    def test_not_for_an_agent_that_is_paused(
        self, test_db, user, scout, machine, chat, five
    ):
        five(chat)
        ensure_chat(test_db, user.id, scout).paused_at = datetime.now(timezone.utc)
        test_db.commit()
        assert claim_due_blocking([machine.id]) == []

    @pytest.mark.parametrize(
        "change", [{"tidies_memory": False}, {"is_archived": True}]
    )
    def test_not_for_one_that_is_switched_off(
        self, test_db, scout, machine, chat, five, change
    ):
        five(chat)
        for name, value in change.items():
            setattr(scout, name, value)
        test_db.commit()
        assert claim_due_blocking([machine.id]) == []

    def test_only_on_the_computers_that_are_there(self, chat, five):
        five(chat)
        assert claim_due_blocking([uuid4()]) == []

    def test_its_other_sessions_are_left_alone(
        self, test_db, user, scout, machine, chat, new_chat, five
    ):
        project_work = new_chat(name="Fix the build")
        ensure_chat(test_db, user.id, scout).agent_instance_id = chat.id
        test_db.commit()
        five(project_work)
        assert claim_due_blocking([machine.id]) == []

    def test_one_that_is_under_way_is_not_given_out_twice(
        self, test_db, machine, chat, five
    ):
        five(chat)
        _claim(machine)
        assert claim_due_blocking([machine.id]) == []
        row = _row(test_db, chat)
        assert row is not None
        row.claimed_at = datetime.now(timezone.utc) - timedelta(hours=1)
        test_db.commit()
        assert _claim(machine).session_id == chat.id


class TestWhatIsRead:
    def test_what_both_said_without_the_rest(self, test_db, scout, machine, chat, say):
        _remember(test_db, scout, "- Likes short answers")
        say(chat, "Which PRs are open?")
        say(chat, "🔧 Using tool: **Bash** - `gh pr list`", by=SenderType.AGENT)
        say(chat, "Hm", by=SenderType.AGENT, thinking=True)
        say(chat, "Two: #12 and #14.", by=SenderType.AGENT)
        say(
            chat,
            "Saved to memory: x",
            by=SenderType.AGENT,
            agent_memory={"action": "remember"},
        )
        for number in range(4):
            say(chat, f"point {number}")

        prompt = _claim(machine).prompt
        assert (
            "User: Which PRs are open?\n\nAgent: Two: #12 and #14.\n\nUser: point 0"
            in prompt
        )
        assert "gh pr list" not in prompt and "Saved to memory" not in prompt
        assert "<memory>\n- Likes short answers\n</memory>" in prompt
        assert "Keeps the PR queue short." in prompt
        assert "team" not in prompt

    def test_only_what_is_new_the_next_time(self, machine, chat, five):
        five(chat)
        save_blocking(_claim(machine), "<title>Points</title><unchanged/>")
        assert claim_due_blocking([machine.id]) == []
        five(chat, ago=timedelta(hours=2))
        prompt = _claim(machine).prompt
        assert prompt.count("User: point 1") == 1
        assert "Up to here it was called: Points" in prompt

    def test_a_long_chat_takes_several_runs(
        self, test_db, machine, chat, say, monkeypatch
    ):
        monkeypatch.setattr(memory_tidy_up, "_EXCERPT_CHARS", 1_000)
        for number in range(12):
            say(chat, f"point {number} {'x' * 200}")
        first = _claim(machine)
        assert "point 0 " in first.prompt and "point 11 " not in first.prompt
        save_blocking(first, "<title>Points</title><unchanged/>")
        second = _claim(machine)
        read = {
            n for n in range(12) for t in (first, second) if f"point {n} " in t.prompt
        }
        assert read == set(range(max(read) + 1)) and len(read) > 4

    def test_a_teams_memory_is_nobodys_own(
        self, test_db, user, scout, machine, chat, five
    ):
        team = Team(name="Crew", slug=f"crew-{uuid4().hex[:6]}")
        test_db.add(team)
        test_db.flush()
        test_db.add(
            TeamMember(team_id=team.id, user_id=user.id, role="owner", status="active")
        )
        scout.team_id = team.id
        test_db.commit()
        five(chat)
        assert "nothing personal about one" in _claim(machine).prompt


MANY = "\n".join(f"- fact {n} about something" for n in range(10))


class TestTheAnswer:
    def test_a_new_memory_and_a_title(self):
        said = read_answer(
            "Sure!\n<title> Open  PRs </title>\n<memory>\n## Style\n- Short  \n</memory>",
            "",
        )
        assert said.title == "Open PRs"
        assert said.memory == "## Style\n- Short"

    def test_nothing_to_change(self):
        said = read_answer("<title>Open PRs</title>\n<unchanged />", MANY)
        assert said.memory is None and said.title == "Open PRs"

    @pytest.mark.parametrize(
        "answer",
        [
            "You've hit your limit · resets 5pm",
            "<memory>\n- cut off in the mid",
            "<memory>\n</memory>",
            "<memory>\n## Facts\n</memory>",
            "<memory>\n- fact 1 about something\n</memory>",
            f"<memory>\n{'x' * 9000}\n</memory>",
        ],
    )
    def test_one_that_would_lose_much_is_refused(self, answer):
        with pytest.raises(AnswerRefused):
            read_answer(answer, MANY)

    def test_a_short_memory_may_be_put_in_order(self):
        said = read_answer("<memory>\n- a and b\n</memory>", "- a\n- b\n- c")
        assert said.memory == "- a and b"


class TestSaving:
    ANSWER = (
        "<title>Open PRs</title>\n<memory>\n- Likes short answers in the morning\n"
        "- Works on the billing team\n</memory>"
    )

    def test_it_is_told_in_the_chat(self, test_db, user, scout, machine, chat, five):
        _remember(test_db, scout, "- Likes short answers\n- Uses tabs for everything")
        five(chat)
        save_blocking(_claim(machine), self.ANSWER)

        assert _memory(test_db, scout).startswith(
            "- Likes short answers in the morning"
        )
        [line] = _lines(test_db, chat)
        assert line.content == "Tidied its memory: 1 saved, 1 changed, 1 removed"
        assert (line.message_metadata or {})["agent_memory"] == {
            "action": "tidy",
            "line": None,
            "saved": 1,
            "changed": 1,
            "removed": 1,
            "revision": 2,
            "agent_profile_id": str(scout.id),
        }
        [newest, _] = MEMORY.revisions(test_db, scout.id)
        assert newest.action == "tidy" and newest.agent_instance_id == chat.id
        # The agent in the chat hears of it with the next message.
        assert take_chat_news(test_db, user.id, chat.id).memory_since == 0

    def test_the_chat_does_not_move_up_in_the_lists(
        self, test_db, machine, chat, five, say
    ):
        five(chat)
        last = say(chat, "Noted.", by=SenderType.AGENT)
        save_blocking(_claim(machine), self.ANSWER)
        [line] = _lines(test_db, chat)
        assert timedelta(0) < line.created_at - last < timedelta(seconds=1)

    def test_nothing_new_is_not_mentioned(self, test_db, scout, machine, chat, five):
        five(chat)
        save_blocking(_claim(machine), "<title>Open PRs</title><unchanged/>")
        assert _lines(test_db, chat) == [] and _memory(test_db, scout) == ""
        row = _row(test_db, chat)
        assert row is not None and row.title == "Open PRs" and row.claimed_at is None

    def test_what_was_changed_meanwhile_stays(
        self, test_db, scout, machine, chat, five
    ):
        _remember(test_db, scout, "- Likes short answers")
        five(chat)
        tidy_up = _claim(machine)
        MEMORY.add_line(
            test_db,
            scout.id,
            "Never on Fridays",
            author=DocumentAuthor(user_id=scout.user_id),
        )
        test_db.commit()
        save_blocking(tidy_up, self.ANSWER)
        saved = _memory(test_db, scout)
        assert "- Never on Fridays" in saved and "billing team" in saved

    def test_switched_off_meanwhile(self, test_db, scout, machine, chat, five):
        five(chat)
        tidy_up = _claim(machine)
        scout.tidies_memory = False
        test_db.commit()
        save_blocking(tidy_up, self.ANSWER)
        assert _memory(test_db, scout) == ""


class TestAReplacedChat:
    def _replace(
        self, user: User, scout: AgentProfile, new_session: Callable[[], AgentInstance]
    ) -> tuple[agent_chats.ReplacedChat, AgentInstance]:
        opening = agent_chats.open_chat_blocking(user.id, scout.id, None)
        assert opening is not None
        fresh = new_session()
        replaced = agent_chats.link_chat_blocking(user.id, opening, fresh.id)
        assert replaced is not None
        return replaced, fresh

    @pytest.fixture
    def new_session(self, test_db, user, machine, scout) -> Callable[[], AgentInstance]:
        def add() -> AgentInstance:
            row = AgentInstance(
                id=uuid4(),
                agent_type_id=test_db.query(AgentType).first().id,
                user_id=user.id,
                machine_id=machine.id,
                status=AgentStatus.ACTIVE,
            )
            test_db.add(row)
            test_db.commit()
            return row

        return add

    def test_it_is_gone_through_at_once(
        self, test_db, user, scout, machine, chat, say, new_session
    ):
        say(chat, "Which PRs are open?", ago=timedelta(minutes=1))
        replaced, fresh = self._replace(user, scout, new_session)
        assert replaced == agent_chats.ReplacedChat(
            chat.id, "Which PRs are open?", "Which PRs are open?"
        )

        tidy_up = _claim(machine)
        assert tidy_up.session_id == chat.id
        save_blocking(tidy_up, TestSaving.ANSWER)

        # It is told in the chat that is open now.
        assert _lines(test_db, chat) == []
        [line] = _lines(test_db, fresh)
        assert line.content.startswith("Tidied its memory")
        undo_document_change(test_db, MEMORY, user.id, scout.id, 1, lambda *_: None)
        assert _memory(test_db, scout) == ""
        [line] = _lines(test_db, fresh)
        assert (line.message_metadata or {})["agent_memory"]["undone"] is True
        assert test_db.get(AgentInstance, chat.id).name == "Open PRs"
        assert _row(test_db, chat) is None
        assert claim_due_blocking([machine.id]) == []

    def test_one_read_to_the_end_has_its_name_already(
        self, test_db, user, scout, machine, chat, five, new_session
    ):
        five(chat)
        save_blocking(_claim(machine), "<title>Open PRs</title><unchanged/>")
        replaced, _ = self._replace(user, scout, new_session)
        assert replaced == agent_chats.ReplacedChat(chat.id, "Open PRs", None)
        assert _row(test_db, chat) is None
        assert claim_due_blocking([machine.id]) == []

    def test_a_name_the_user_gave_stays(
        self, test_db, user, scout, machine, chat, say, new_session
    ):
        chat.name = "My own name"
        test_db.commit()
        say(chat, "Which PRs are open?")
        replaced, _ = self._replace(user, scout, new_session)
        assert replaced.began_with is None
        save_blocking(_claim(machine), "<title>Open PRs</title><unchanged/>")
        test_db.expire_all()
        assert test_db.get(AgentInstance, chat.id).name == "My own name"

    def test_so_does_one_given_after_it_was_replaced(
        self, test_db, user, scout, machine, chat, say, new_session, monkeypatch
    ):
        say(chat, "Which PRs are open?")
        replaced, _ = self._replace(user, scout, new_session)
        test_db.expire_all()
        test_db.get(AgentInstance, chat.id).name = "My own name"
        test_db.commit()
        monkeypatch.setattr(
            agent_chats, "generate_conversation_title", lambda _: "Open pull requests"
        )
        agent_chats.name_replaced_chat_blocking(replaced)
        save_blocking(_claim(machine), "<title>Open PRs</title><unchanged/>")
        test_db.expire_all()
        assert test_db.get(AgentInstance, chat.id).name == "My own name"

    def test_the_title_every_session_gets_comes_first(
        self, test_db, user, scout, machine, chat, say, new_session, monkeypatch
    ):
        asked: list[str] = []

        def title(text: str) -> str:
            asked.append(text)
            return "Open pull requests"

        monkeypatch.setattr(agent_chats, "generate_conversation_title", title)
        say(chat, "Which PRs are open?\n" + "x" * 100)
        replaced, _ = self._replace(user, scout, new_session)
        assert replaced.name.endswith("…")
        agent_chats.name_replaced_chat_blocking(replaced)
        assert asked[0].startswith("Which PRs are open?\nxxx")
        test_db.expire_all()
        assert test_db.get(AgentInstance, chat.id).name == "Open pull requests"
        # The run that reads all of it knows better.
        save_blocking(_claim(machine), "<title>Open PRs</title><unchanged/>")
        test_db.expire_all()
        assert test_db.get(AgentInstance, chat.id).name == "Open PRs"

    def test_without_a_model_for_titles_it_keeps_its_first_words(
        self, test_db, user, scout, chat, say, new_session, monkeypatch
    ):
        monkeypatch.setattr(agent_chats, "generate_conversation_title", lambda _: None)
        say(chat, "Which PRs are open?")
        replaced, _ = self._replace(user, scout, new_session)
        agent_chats.name_replaced_chat_blocking(replaced)
        test_db.expire_all()
        assert test_db.get(AgentInstance, chat.id).name == "Which PRs are open?"

    def test_it_is_left_alone_when_that_is_switched_off(
        self, test_db, user, scout, machine, chat, say, new_session
    ):
        scout.tidies_memory = False
        test_db.commit()
        say(chat, "Which PRs are open?")
        self._replace(user, scout, new_session)
        assert _row(test_db, chat) is None
        scout.tidies_memory = True
        test_db.commit()
        assert claim_due_blocking([machine.id]) == []


class TestTryingAgain:
    def test_soon_when_it_could_not_be_asked(self, test_db, machine, chat, five):
        five(chat)
        put_off_blocking(_claim(machine), failed=False)
        assert claim_due_blocking([machine.id]) == []
        row = _row(test_db, chat)
        assert row is not None and row.failures == 0 and row.retry_at is not None
        assert row.retry_at < datetime.now(timezone.utc) + timedelta(minutes=6)

    def test_a_part_that_keeps_failing_is_left_out(self, test_db, machine, chat, five):
        five(chat)
        for _ in range(3):
            tidy_up = _claim(machine)
            put_off_blocking(tidy_up, failed=True)
            row = _row(test_db, chat)
            assert row is not None
            if row.retry_at is not None:
                assert row.retry_at > datetime.now(timezone.utc) + timedelta(hours=5)
                row.retry_at = None
                test_db.commit()
        assert claim_due_blocking([machine.id]) == []
        row = _row(test_db, chat)
        assert row is not None
        assert (row.read_until, row.failures) == (tidy_up.read_until, 0)


class FakeRouter:
    def __init__(self, machine_id: UUID, answer: dict | RpcError) -> None:
        self.machine_id = machine_id
        self.answer = answer
        self.asked: list[dict] = []

    def machines_serving(self, method: str) -> set[str]:
        return {str(self.machine_id)} if method == ASK_METHOD else set()

    async def call(
        self, user_id: str, machine_id: str, method: str, params: dict, **_: object
    ) -> dict:
        self.asked.append(params)
        await asyncio.sleep(0)
        if isinstance(self.answer, RpcError):
            raise self.answer
        return self.answer


class TestTheSweep:
    @pytest.fixture
    def run(self, machine, monkeypatch) -> Iterator[Callable]:
        async def go(answer: dict | RpcError) -> FakeRouter:
            router = FakeRouter(machine.id, answer)
            monkeypatch.setattr(sweep, "rpc_router", router)
            tidy_ups = MemoryTidyUps()
            await tidy_ups.start_due()
            # The computer is busy with it.
            await tidy_ups.start_due()
            await asyncio.gather(*list(tidy_ups._running.values()))
            assert tidy_ups._running == {}
            return router

        yield go

    async def test_the_agent_is_asked_and_its_answer_kept(
        self, test_db, scout, chat, five, run
    ):
        five(chat)
        router = await run({"text": TestSaving.ANSWER})
        [asked] = router.asked
        assert asked["agent"] == "codex" and asked["model"] == "gpt-6"
        assert "User: point 1" in asked["prompt"]
        assert "billing team" in _memory(test_db, scout)

    @pytest.mark.parametrize(
        ("answer", "failures"),
        [
            ({"error": "not signed in"}, 1),
            ({"text": "I can't do that."}, 1),
            ({"error": "answering another question", "error_code": BUSY}, 0),
            (RpcError("timeout"), 1),
            (RpcError("target_disconnected"), 0),
        ],
    )
    async def test_it_is_put_off_without_one(
        self, test_db, chat, five, run, answer, failures
    ):
        five(chat)
        await run(answer)
        row = _row(test_db, chat)
        assert row is not None
        assert row.failures == failures and row.claimed_at is None
        assert row.retry_at is not None and row.read_until is None
