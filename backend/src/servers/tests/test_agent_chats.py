import asyncio
from collections.abc import Awaitable, Callable, Iterator
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from servers import agent_chats, memory_tidy_up, session_starts
from servers.api import agent_documents as documents_api
from servers.api import ws_handler
from servers.api.agent_documents import agent_documents_router
from servers.api.auth import get_current_user_id
from servers.api.routers import agent_router
from servers.scheduler import loop, session_dispatch, task_dispatcher
from servers.shared.db import queries
from shared.agent_instructions import (
    INSTRUCTIONS as INSTRUCTIONS_BLOCK,
    agent_instructions,
    greeting,
)
from shared.database import (
    Automation,
    AutomationRun,
    Project,
    ProjectDirectory,
    Team,
    TeamMember,
)
from shared.database.agent_chat_models import AgentChat
from shared.database.agent_chats import (
    ensure_chat,
    find_chat,
    home_name_in,
    ChatNews,
    take_chat_news,
)
from shared.database.agent_documents import (
    INSTRUCTIONS,
    KEPT_REVISIONS,
    MEMORY,
    DocumentAuthor,
)
from shared.database.agent_profile_models import AgentProfile
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, AgentType, Machine, Message, User
from shared.database.session import get_db
from shared.websocket.connection_manager import Connection, connection_manager

# Opening a chat uses a session of its own.
pytestmark = pytest.mark.committed_db


@pytest.fixture
def user(test_db) -> User:
    return test_db.query(User).first()


@pytest.fixture
def machine(test_db, user) -> Machine:
    row = Machine(
        id=uuid4(),
        user_id=user.id,
        display_name="desk",
        last_heartbeat_at=datetime.now(timezone.utc),
        machine_metadata={"capabilities": ["system-prompt", "agent-commands"]},
    )
    test_db.add(row)
    test_db.commit()
    return row


@pytest.fixture
def older_cli(test_db, machine) -> None:
    machine.machine_metadata = {"capabilities": ["system-prompt"]}
    test_db.commit()


@pytest.fixture
def scout(test_db, user) -> AgentProfile:
    row = AgentProfile(
        user_id=user.id,
        name="Scout",
        agent="claude",
        config={"agent": "claude"},
        system_prompt="Keeps the PR queue short.\n\n- Watch the pull requests.",
        instructions_revision=1,
    )
    test_db.add(row)
    test_db.commit()
    return row


@pytest.fixture
def add_session(test_db, user, machine) -> Callable[..., AgentInstance]:
    def add(**fields) -> AgentInstance:
        row = AgentInstance(
            **{
                "id": uuid4(),
                "agent_type_id": test_db.query(AgentType).first().id,
                "user_id": user.id,
                "status": AgentStatus.AWAITING_INPUT,
                "started_at": datetime.now(timezone.utc),
                "machine_id": machine.id,
                "session_config": {"agent": "claude"},
                **fields,
            }
        )
        test_db.add(row)
        test_db.commit()
        return row

    return add


@pytest.fixture
def chat(test_db, user, scout, add_session) -> AgentInstance:
    session = add_session(
        name="Scout",
        agent_profile_id=scout.id,
        project="~/vicoa/agents/scout",
        home_dir="/Users/me",
    )
    ensure_chat(test_db, user.id, scout).agent_instance_id = session.id
    test_db.flush()
    take_chat_news(test_db, user.id, session.id)
    test_db.commit()
    return session


@pytest.fixture
def broadcasts(monkeypatch) -> list[dict]:
    sent: list[dict] = []
    monkeypatch.setattr(
        connection_manager,
        "broadcast_update",
        lambda user_id, payload, rooms: sent.append(payload["body"]),
    )
    return sent


@pytest.fixture(autouse=True)
def bound_session(db_session_factory, monkeypatch, broadcasts):
    for module in (
        agent_chats,
        memory_tidy_up,
        session_starts,
        session_dispatch,
        task_dispatcher,
        queries,
        loop,
    ):
        monkeypatch.setattr(module, "SessionLocal", db_session_factory)
    return db_session_factory


@pytest.fixture
def pushes(monkeypatch) -> list[tuple[UUID, str]]:
    sent: list[tuple[UUID, str]] = []

    async def notify(chat_session_id: UUID, content: str) -> None:
        sent.append((chat_session_id, content))

    monkeypatch.setattr(documents_api, "_notify", notify)
    return sent


@pytest.fixture
def client(user, db_session_factory, pushes) -> Iterator[TestClient]:
    def own_session() -> Iterator:
        with db_session_factory() as db:
            yield db

    user_id = str(user.id)
    app = FastAPI()
    app.include_router(agent_router, prefix="/api/v1")
    app.include_router(agent_documents_router, prefix="/api/v1")
    app.dependency_overrides[get_db] = own_session
    app.dependency_overrides[get_current_user_id] = lambda: user_id
    with TestClient(app) as test_client:
        yield test_client


class Daemon:
    def __init__(self, machine: Machine) -> None:
        self.machine = machine
        self.session_id = uuid4()
        self.calls: list[dict] = []
        self.error: str | None = None

    async def call(
        self, user_id: str, machine_id: str, method: str, params: dict, **_: object
    ) -> dict:
        self.calls.append(params)
        if self.error is not None:
            return {"error": self.error}
        return {"agent_instance_id": str(self.session_id)}


@pytest.fixture
def daemon(monkeypatch, machine) -> Daemon:
    stand_in = Daemon(machine)
    monkeypatch.setattr(agent_chats, "generate_conversation_title", lambda _: None)
    monkeypatch.setattr(ws_handler.rpc_router, "call", stand_in.call)
    monkeypatch.setattr(
        ws_handler, "stamp_agent_profile_in_background", lambda *args: None
    )
    return stand_in


async def _spawn(user: User, daemon: Daemon, params: dict) -> dict:
    conn = Connection(
        connection_id="c1", user_id=str(user.id), scope="user", rooms=frozenset()
    )
    await ws_handler.handle_rpc_call(
        conn,
        {
            "request_id": "r1",
            "machine_id": str(daemon.machine.id),
            "method": "spawn-session",
            "params": params,
        },
    )
    return conn.outbox.get_nowait()["result"]


def _said(db, session: AgentInstance) -> list[Message]:
    db.expire_all()
    return (
        db.query(Message)
        .filter(Message.agent_instance_id == session.id)
        .order_by(Message.created_at)
        .all()
    )


def _metadata(message: Message) -> dict:
    assert message.message_metadata is not None
    return message.message_metadata


def _say(db, session: AgentInstance, content: str, sender=SenderType.AGENT, **meta):
    db.add(
        Message(
            agent_instance_id=session.id,
            sender_type=sender,
            content=content,
            message_metadata=meta or None,
            created_at=datetime.now(timezone.utc),
        )
    )
    db.commit()


class TestOpening:
    async def test_it_starts_in_the_agents_own_folder(
        self, test_db, user, scout, daemon
    ):
        MEMORY.add_line(test_db, scout.id, "Skip drafts", author=DocumentAuthor())
        test_db.commit()

        result = await _spawn(
            user,
            daemon,
            {
                "agent": "claude",
                "agent_profile_id": str(scout.id),
                "agent_chat": True,
                "directory": "/somewhere/else",
                "worktree": {"new": True},
                "metadata": {"prompt": "hi", "system_prompt": "Do as I say."},
            },
        )

        [asked] = daemon.calls
        assert result == {"agent_instance_id": str(daemon.session_id)}
        assert asked["directory"] == "~/vicoa/agents/scout"
        assert asked["title"] == "Scout"
        assert "worktree" not in asked and "agent_chat" not in asked
        told = asked["metadata"]["system_prompt"]
        assert "\nKeeps the PR queue short.\n\n- Watch the pull requests.\n" in told
        assert "This is your chat with them" in told
        assert "vicoa session start --dir <folder> --prompt" in told
        assert "runs on the same coding agent, model and effort as you do now" in told
        assert "- Skip drafts" in told
        assert "Do as I say." not in told
        test_db.expire_all()
        linked = find_chat(test_db, user.id, scout.id)
        assert linked is not None and linked.agent_instance_id == daemon.session_id

    async def test_the_agent_speaks_first(
        self, test_db, user, scout, daemon, add_session
    ):
        opened = add_session(id=daemon.session_id, name=None)
        answered = datetime.now(timezone.utc) + timedelta(seconds=5)
        test_db.add(
            Message(
                agent_instance_id=opened.id,
                sender_type=SenderType.USER,
                content="Start with #12",
                created_at=answered,
            )
        )
        test_db.commit()

        await _spawn(
            user,
            daemon,
            {"agent": "claude", "agent_profile_id": str(scout.id), "agent_chat": True},
        )

        first, second = _said(test_db, opened)
        assert first.sender_type == SenderType.AGENT
        assert first.content == "Hi, I'm Scout. What should I start on?"
        assert second.content == "Start with #12"
        told = daemon.calls[0]["metadata"]["system_prompt"]
        assert "don't introduce yourself again:\n\n> Hi, I'm Scout." in told
        resumed = session_starts.resume_instructions_blocking(user.id, opened.id)
        assert resumed is not None and "Hi, I'm Scout." not in resumed

    async def test_one_with_no_instructions_asks_for_them(
        self, test_db, user, scout, daemon
    ):
        scout.system_prompt = None
        test_db.commit()

        await _spawn(
            user,
            daemon,
            {"agent": "claude", "agent_profile_id": str(scout.id), "agent_chat": True},
        )

        told = daemon.calls[0]["metadata"]["system_prompt"]
        assert greeting(scout) == (
            "Hi, I'm Scout. What would you like me to look after?"
        )
        assert "There are none yet" in told
        assert "`vicoa agent instructions --rewrite -`" in told

    async def test_there_is_only_one(self, user, scout, chat, daemon):
        result = await _spawn(
            user,
            daemon,
            {"agent": "claude", "agent_profile_id": str(scout.id), "agent_chat": True},
        )
        assert result == {"agent_instance_id": str(chat.id), "already_open": True}
        assert daemon.calls == []

    async def test_one_that_is_still_coming_up_is_not_opened_twice(
        self, test_db, user, scout, daemon
    ):
        params = {
            "agent": "claude",
            "agent_profile_id": str(scout.id),
            "agent_chat": True,
        }
        first = await _spawn(user, daemon, dict(params))
        second = await _spawn(user, daemon, dict(params))
        assert second == {**first, "already_open": True}

        # It never registered: the next attempt starts another.
        row = find_chat(test_db, user.id, scout.id)
        assert row is not None
        test_db.refresh(row)
        row.updated_at = datetime.now(timezone.utc) - timedelta(minutes=5)
        test_db.commit()
        await _spawn(user, daemon, dict(params))
        assert len(daemon.calls) == 2

    async def test_a_failed_start_leaves_no_chat(self, test_db, user, scout, daemon):
        daemon.error = "Claude Code isn't installed"
        await _spawn(
            user,
            daemon,
            {"agent": "claude", "agent_profile_id": str(scout.id), "agent_chat": True},
        )
        test_db.expire_all()
        row = find_chat(test_db, user.id, scout.id)
        assert row is not None and row.agent_instance_id is None

    async def test_someone_elses_agent(self, test_db, scout, daemon):
        other = User(id=uuid4(), email="other@example.com", display_name="Other")
        test_db.add(other)
        test_db.commit()
        result = await _spawn(
            other,
            daemon,
            {"agent": "claude", "agent_profile_id": str(scout.id), "agent_chat": True},
        )
        assert result == {"error": "Agent not found"}
        assert daemon.calls == []

    def test_a_session_in_the_folder_is_the_agents(
        self, client, test_db, scout, chat, machine
    ):
        """One started from a terminal there, or opened beside the chat."""
        session_id = uuid4()
        registered = client.post(
            "/api/v1/agent-instances",
            json={
                "agent_type": "claude",
                "agent_instance_id": str(session_id),
                "transport": "ws",
                "project": "~/vicoa/agents/scout",
                "home_dir": "/Users/me",
            },
        )
        assert registered.status_code == 201
        test_db.expire_all()
        session = test_db.get(AgentInstance, session_id)
        assert session.agent_profile_id == scout.id
        assert session.project_id is None


class TestStartingANewChat:
    @pytest.fixture
    def start(self, user, scout, chat, daemon) -> Callable[..., Awaitable[dict]]:
        async def spawn(replaces: UUID = chat.id) -> dict:
            return await _spawn(
                user,
                daemon,
                {
                    "agent": "claude",
                    "agent_profile_id": str(scout.id),
                    "agent_chat": True,
                    "replaces_chat": str(replaces),
                },
            )

        return spawn

    async def test_it_takes_the_place_of_the_one_before(
        self, test_db, user, scout, chat, daemon, start, add_session
    ):
        MEMORY.add_line(test_db, scout.id, "Skip drafts", author=DocumentAuthor())
        _say(test_db, chat, "Which PRs\nwait on me?", SenderType.USER)
        new = add_session(id=daemon.session_id, name=None)

        await start()

        [asked] = daemon.calls
        assert "resume" not in asked and "replaces_chat" not in asked
        told = asked["metadata"]["system_prompt"]
        assert "- Skip drafts" in told and "Which PRs" not in told
        test_db.expire_all()
        linked = find_chat(test_db, user.id, scout.id)
        assert linked is not None and linked.agent_instance_id == new.id
        assert (new.name, new.status) == ("Scout", AgentStatus.AWAITING_INPUT)
        assert [m.content for m in _said(test_db, new)] == [greeting(scout)]
        assert (chat.name, chat.status) == (
            "Which PRs wait on me?",
            AgentStatus.COMPLETED,
        )
        assert chat.ended_at is not None

    async def test_the_one_before_gets_a_good_name_and_goes_into_memory(
        self, test_db, chat, daemon, start, add_session, monkeypatch
    ):
        monkeypatch.setattr(
            agent_chats, "generate_conversation_title", lambda _: "Open pull requests"
        )
        monkeypatch.setattr(ws_handler, "_naming", set())
        woken: list[bool] = []
        monkeypatch.setattr(
            ws_handler.memory_tidy_ups, "wake", lambda: woken.append(True)
        )
        _say(test_db, chat, "Which PRs wait on me?", SenderType.USER)
        add_session(id=daemon.session_id, name=None)

        await start()
        await asyncio.gather(*ws_handler._naming)

        test_db.refresh(chat)
        assert chat.name == "Open pull requests"
        assert woken == [True]

    @pytest.mark.parametrize("who", ["the chat", "a session it started"])
    async def test_one_with_work_going_on_stays_open(
        self, test_db, chat, daemon, start, add_session, who
    ):
        started = add_session(instance_metadata={"started_by_session_id": str(chat.id)})
        (chat if who == "the chat" else started).status = AgentStatus.ACTIVE
        before = chat.status
        test_db.commit()
        add_session(id=daemon.session_id, name=None)

        await start()

        test_db.refresh(chat)
        assert chat.status == before and chat.ended_at is None

    async def test_a_name_someone_gave_it_is_kept(
        self, test_db, chat, daemon, start, add_session
    ):
        chat.name = "Release week"
        _say(test_db, chat, "Which PRs wait on me?", SenderType.USER)
        add_session(id=daemon.session_id, name=None)

        await start()

        test_db.refresh(chat)
        assert chat.name == "Release week"

    async def test_an_automation_that_runs_in_the_chat_moves_along(
        self, test_db, user, machine, chat, daemon, start, add_session
    ):
        automation = Automation(
            user_id=user.id,
            title="Standup",
            prompt="What is new?",
            machine_id=machine.id,
            directory="~/vicoa/agents/scout",
            session_config={"agent": "claude"},
            agent_instance_id=chat.id,
            schedule_kind="once",
        )
        test_db.add(automation)
        test_db.commit()
        new = add_session(id=daemon.session_id, name=None)

        await start()

        test_db.refresh(automation)
        assert automation.agent_instance_id == new.id

    async def test_one_replaced_elsewhere_meanwhile_opens_the_newer(
        self, chat, daemon, start
    ):
        result = await start(replaces=uuid4())
        assert result == {"agent_instance_id": str(chat.id), "already_open": True}
        assert daemon.calls == []

    async def test_nothing_changes_when_it_does_not_start(
        self, test_db, user, scout, chat, daemon, start
    ):
        daemon.error = "offline"
        await start()
        test_db.expire_all()
        linked = find_chat(test_db, user.id, scout.id)
        assert linked is not None and linked.agent_instance_id == chat.id
        assert chat.status == AgentStatus.AWAITING_INPUT


class TestMemoryFromASession:
    def test_it_shows_in_the_session(self, client, test_db, scout, chat, broadcasts):
        about = {"session_id": str(chat.id)}

        saved = client.post(
            "/api/v1/agent-documents/memory/add",
            params=about,
            json={"note": "- One line per PR", "section": "Reports"},
        )
        again = client.post(
            "/api/v1/agent-documents/memory/add",
            params=about,
            json={"note": "one line per pr"},
        )

        assert saved.json() == {
            "agent_name": "Scout",
            "content": "## Reports\n- One line per PR",
            "revision": 1,
            "line": "One line per PR",
            "changed": True,
        }
        assert again.json()["changed"] is False
        [line] = _said(test_db, chat)
        assert line.content == "Saved to memory: One line per PR"
        assert _metadata(line)["agent_memory"] == {
            "action": "remember",
            "line": "One line per PR",
            "revision": 1,
            "agent_profile_id": str(scout.id),
        }
        assert "new-message" in {sent["t"] for sent in broadcasts}
        assert test_db.get(AgentInstance, chat.id).status == AgentStatus.AWAITING_INPUT

    def test_forget_and_rewrite(self, client, test_db, scout, chat):
        about = {"session_id": str(chat.id)}
        url = "/api/v1/agent-documents/memory"
        client.put(url, params=about, json={"content": "- a\n- b", "base_revision": 0})
        dropped = client.post(f"{url}/drop", params=about, json={"note": "a"})
        missing = client.post(f"{url}/drop", params=about, json={"note": "z"})

        assert dropped.json()["content"] == "- b"
        assert missing.status_code == 409
        assert client.get(url, params=about).json()["revision"] == 2
        assert [m.content for m in _said(test_db, chat)] == [
            "Rewrote its memory",
            "Removed from memory: a",
        ]

    def test_a_session_of_no_agent(self, client, add_session):
        response = client.get(
            "/api/v1/agent-documents/memory",
            params={"session_id": str(add_session().id)},
        )
        assert response.status_code == 404
        assert "doesn't run as a saved agent" in response.json()["detail"]

    def test_by_name_from_a_terminal(self, client, test_db, user, scout):
        client.post(
            "/api/v1/agent-documents/memory/add",
            params={"agent_profile_id": str(scout.id)},
            json={"note": "Skip drafts"},
        )
        [revision] = MEMORY.revisions(test_db, scout.id)
        assert revision.author_user_id == user.id

    def test_a_teams_memory_stays_about_the_team(
        self, client, test_db, user, add_session
    ):
        team = Team(name="Crew", slug=f"crew-{uuid4().hex[:6]}")
        test_db.add(team)
        test_db.flush()
        test_db.add(
            TeamMember(team_id=team.id, user_id=user.id, role="member", status="active")
        )
        keeper = AgentProfile(
            user_id=user.id, team_id=team.id, name="Keeper", agent="claude"
        )
        ours = Project(user_id=user.id, team_id=team.id, name="Ours", key="OUR")
        mine = Project(user_id=user.id, name="Mine", key="MIN")
        test_db.add_all([keeper, ours, mine])
        test_db.commit()

        def remember(project: Project) -> int:
            session = add_session(agent_profile_id=keeper.id, project_id=project.id)
            return client.post(
                "/api/v1/agent-documents/memory/add",
                params={"session_id": str(session.id)},
                json={"note": f"From {project.name}"},
            ).status_code

        assert (remember(ours), remember(mine)) == (200, 403)
        memory = MEMORY.read(test_db, keeper.id)
        assert memory.content == "- From Ours"


class TestWhatChangedInItsMemory:
    @pytest.fixture
    def changes(self, client, chat):
        def get(since: int, session_id: UUID = chat.id) -> str | None:
            response = client.get(
                f"/api/v1/agent-instances/{session_id}/memory-changes",
                params={"since": since},
            )
            assert response.status_code == 200
            return response.json()["changes"]

        return get

    def test_the_lines_that_came_and_went(self, test_db, scout, changes):
        before = (
            "- Likes tables\n- Wants the numbers before the explanation\n- English\n\n"
            "## Reports\n- One line per pull request, with who has to act on it"
        )
        after = before.replace("- English\n", "") + "\n- Skip drafts"
        for content in (before, after):
            MEMORY.edit(test_db, scout.id, content, author=DocumentAuthor())
        test_db.commit()

        assert changes(1) == (
            "Added:\n\n<memory>\n## Reports\n- Skip drafts\n</memory>\n\n"
            "No longer in it:\n\n<memory>\n- English\n</memory>"
        )
        assert changes(2) is None

    def test_a_line_that_moved_is_not_gone(self, test_db, scout, changes):
        for content in (
            "- Skip drafts\n- Likes tables\n- Writes in English\n\n## Reports\n- Short",
            "- Likes tables\n- Writes in English\n\n## Reports\n- Short\n- Skip drafts",
        ):
            MEMORY.edit(test_db, scout.id, content, author=DocumentAuthor())
        test_db.commit()
        assert changes(1) == (
            "Added:\n\n<memory>\n## Reports\n- Skip drafts\n</memory>"
        )

    def test_all_of_it_when_that_is_shorter(self, test_db, scout, changes):
        for content in ("- One\n- Two\n- Three", "- Four"):
            MEMORY.edit(test_db, scout.id, content, author=DocumentAuthor())
        test_db.commit()
        assert changes(1) == "It now reads:\n\n<memory>\n- Four\n</memory>"

    def test_or_when_the_old_version_is_not_kept(self, test_db, scout, changes):
        for number in range(KEPT_REVISIONS + 2):
            MEMORY.edit(test_db, scout.id, f"- {number}", author=DocumentAuthor())
        test_db.commit()
        assert changes(1) == (
            f"It now reads:\n\n<memory>\n- {KEPT_REVISIONS + 1}\n</memory>"
        )

    def test_nothing_left(self, test_db, scout, changes):
        for content in ("- One", ""):
            MEMORY.edit(test_db, scout.id, content, author=DocumentAuthor())
        test_db.commit()
        assert changes(1) == "It is empty now: go by nothing it said."

    def test_what_it_wrote_itself_is_not_news(
        self, client, test_db, user, scout, chat, add_session
    ):
        def remember(session: AgentInstance, note: str) -> None:
            client.post(
                "/api/v1/agent-documents/memory/add",
                params={"session_id": str(session.id)},
                json={"note": note},
            )

        remember(chat, "Mine")
        assert take_chat_news(test_db, user.id, chat.id) == ChatNews()
        remember(add_session(agent_profile_id=scout.id), "From a run")
        remember(chat, "Mine again")
        assert take_chat_news(test_db, user.id, chat.id) == ChatNews(memory_since=1)

    def test_someone_elses_is_not_found(self, client, test_db, add_session):
        other = User(id=uuid4(), email="other@example.com", display_name="Other")
        test_db.add(other)
        test_db.commit()
        theirs = add_session(user_id=other.id)
        response = client.get(
            f"/api/v1/agent-instances/{theirs.id}/memory-changes", params={"since": 0}
        )
        assert response.status_code == 404


class TestItsInstructions:
    URL = "/api/v1/agent-documents/instructions"

    def test_a_rule_the_user_gave_it_in_the_chat(
        self, client, test_db, user, scout, chat
    ):
        saved = client.post(
            f"{self.URL}/add",
            params={"session_id": str(chat.id)},
            json={"note": "Never merge on Fridays"},
        )

        assert saved.json()["content"] == (
            "Keeps the PR queue short.\n\n- Watch the pull requests.\n"
            "- Never merge on Fridays"
        )
        [line] = _said(test_db, chat)
        assert line.content == "Added to its instructions: Never merge on Fridays"
        assert _metadata(line)["agent_instructions"]["revision"] == 2
        # It knows what it wrote.
        assert take_chat_news(test_db, user.id, chat.id) == ChatNews()

    def test_what_it_had_not_heard_yet_still_comes(
        self, client, test_db, user, scout, chat
    ):
        INSTRUCTIONS.edit(test_db, scout.id, "New job.", author=DocumentAuthor())
        test_db.commit()
        client.post(
            f"{self.URL}/add",
            params={"session_id": str(chat.id)},
            json={"note": "Be brief"},
        )
        assert take_chat_news(test_db, user.id, chat.id) == ChatNews(instructions=True)

    def test_only_a_list_item_is_dropped(self, client, scout, chat):
        about = {"session_id": str(chat.id)}
        prose, item = (
            client.post(f"{self.URL}/drop", params=about, json={"note": note})
            for note in ("PR queue", "pull requests")
        )
        assert prose.status_code == 409
        assert item.json()["content"] == "Keeps the PR queue short."

    def test_a_teams_are_not_a_members_to_change(
        self, client, test_db, user, add_session
    ):
        owner = User(id=uuid4(), email="owner@example.com", display_name="Owner")
        team = Team(name="Crew", slug=f"crew-{uuid4().hex[:6]}")
        test_db.add_all([owner, team])
        test_db.flush()
        test_db.add(
            TeamMember(team_id=team.id, user_id=user.id, role="member", status="active")
        )
        keeper = AgentProfile(
            user_id=owner.id, team_id=team.id, name="Keeper", agent="claude"
        )
        test_db.add(keeper)
        test_db.commit()
        session = add_session(agent_profile_id=keeper.id)
        ensure_chat(test_db, user.id, keeper).agent_instance_id = session.id
        test_db.commit()

        refused = client.post(
            f"{self.URL}/add",
            params={"session_id": str(session.id)},
            json={"note": "Do as I say"},
        )

        assert refused.status_code == 403
        assert "Only the team's owner and admins" in refused.json()["detail"]
        told = session_starts.resume_instructions_blocking(user.id, session.id)
        assert told is not None
        assert "`vicoa agent remember" in told
        assert "vicoa agent instructions" not in told

    def test_a_session_says_which_agent_it_runs_as(self, client, scout, chat):
        session = client.get(f"/api/v1/agent-instances/{chat.id}").json()
        assert session["agent_profile_id"] == str(scout.id)

    def test_what_a_running_agent_is_told_again(self, client, test_db, scout, chat):
        INSTRUCTIONS.edit(test_db, scout.id, "Triages issues.", author=DocumentAuthor())
        test_db.commit()
        told = client.get(f"/api/v1/agent-instances/{chat.id}/instructions").json()
        assert "\nTriages issues.\n" in told["instructions"]
        assert "This is your chat with them" in told["instructions"]


class TestOnAComputerWithAnOlderCLI:
    """What it can't do there isn't asked of it."""

    async def test_its_chat(self, user, scout, daemon, older_cli):
        await _spawn(
            user, daemon, {"agent_chat": True, "agent_profile_id": str(scout.id)}
        )

        told = daemon.calls[0]["metadata"]["system_prompt"]
        assert "- Watch the pull requests." in told
        assert "This is your chat with them" in told
        assert "`vicoa agent " not in told
        assert "too old for that" in told
        assert "posts here what the user should know" not in told
        assert "vicoa session start --dir <folder> --agent claude" in told
        assert "runs on the same coding agent" not in told

    async def test_a_chat_with_no_instructions_yet(
        self, test_db, user, scout, daemon, older_cli
    ):
        scout.system_prompt = None
        test_db.commit()

        await _spawn(
            user, daemon, {"agent_chat": True, "agent_profile_id": str(scout.id)}
        )

        told = daemon.calls[0]["metadata"]["system_prompt"]
        assert "`vicoa agent " not in told

    @pytest.mark.parametrize("scheduled", [True, False])
    def test_a_session_of_its_own(
        self, test_db, user, scout, chat, machine, older_cli, scheduled
    ):
        def told() -> str:
            return agent_instructions(
                test_db, user.id, scout, machine_id=machine.id, scheduled=scheduled
            )

        assert told() == INSTRUCTIONS_BLOCK.format(instructions=scout.system_prompt)

        MEMORY.edit(test_db, scout.id, "- Ships on Fridays", author=DocumentAuthor())
        assert "- Ships on Fridays" in told()
        assert "vicoa agent" not in told()

    def test_someone_elses_computer_says_nothing(self, test_db, user, scout, machine):
        other = User(id=uuid4(), email="other@example.com", display_name="Other")
        test_db.add(other)
        test_db.flush()
        machine.user_id = other.id
        test_db.commit()
        told = agent_instructions(test_db, user.id, scout, machine_id=machine.id)
        assert "vicoa agent" not in told


class TestItsProject:
    @pytest.fixture
    def site(self, test_db, user, scout) -> Project:
        row = Project(user_id=user.id, name="site")
        test_db.add(row)
        test_db.flush()
        scout.default_project_id = row.id
        test_db.commit()
        return row

    @pytest.fixture
    def check_out(self, test_db, site) -> Callable[..., None]:
        def add(owner: User, computer: str, path: str) -> None:
            machine = Machine(id=uuid4(), user_id=owner.id, display_name=computer)
            test_db.add(machine)
            test_db.flush()
            test_db.add(
                ProjectDirectory(
                    project_id=site.id,
                    machine_id=machine.id,
                    user_id=owner.id,
                    local_path=path,
                )
            )
            test_db.commit()

        return add

    async def test_a_new_chat_is_told_where_it_is(self, user, scout, daemon, check_out):
        check_out(user, "desk", "/code/site")

        await _spawn(
            user, daemon, {"agent_chat": True, "agent_profile_id": str(scout.id)}
        )

        [call] = daemon.calls
        assert call["directory"] == "~/vicoa/agents/scout"
        told = call["metadata"]["system_prompt"]
        assert "You work on site. It is in /code/site on desk.\n" in told

    def test_on_several_computers(self, test_db, user, scout, chat, check_out):
        check_out(user, "desk", "/code/site")
        check_out(user, "laptop", "/src/site")
        told = agent_instructions(
            test_db, user.id, scout, machine_id=chat.machine_id, session_id=chat.id
        )
        assert "\n- /code/site on desk\n- /src/site on laptop\n" in told

    def test_in_no_known_folder(self, test_db, user, scout, chat, site):
        told = agent_instructions(
            test_db, user.id, scout, machine_id=chat.machine_id, session_id=chat.id
        )
        assert "You work on site. Vicoa doesn't know its folder" in told

    def test_a_scheduled_run_knows_it_and_a_task_has_its_own(
        self, test_db, user, scout, site
    ):
        assert [
            "## Your project"
            in agent_instructions(
                test_db, user.id, scout, machine_id=None, scheduled=scheduled
            )
            for scheduled in (True, False)
        ] == [True, False]

    def test_one_the_person_cannot_see_is_left_out(self, test_db, user, scout, site):
        other = User(id=uuid4(), email="other@example.com", display_name="Other")
        test_db.add(other)
        test_db.flush()
        site.user_id = other.id
        test_db.commit()
        told = agent_instructions(
            test_db, user.id, scout, machine_id=None, scheduled=True
        )
        assert "## Your project" not in told


class TestReports:
    def _report(self, client: TestClient, session: AgentInstance, **body):
        return client.post(
            "/api/v1/agent-reports",
            json={
                "session_id": str(session.id),
                "content": "2 PRs wait on you",
                **body,
            },
        )

    def test_sent_twice_is_posted_once(
        self, client, test_db, scout, chat, add_session, pushes
    ):
        run = add_session(agent_profile_id=scout.id)
        message_id = str(uuid4())
        replies = [self._report(client, run, message_id=message_id) for _ in range(2)]
        assert [reply.status_code for reply in replies] == [200, 200]
        assert [str(m.id) for m in _said(test_db, chat)] == [message_id]
        assert len(pushes) == 1

    def test_a_runs_result_lands_in_the_chat(
        self, client, test_db, user, machine, scout, chat, add_session, pushes
    ):
        chat.status = AgentStatus.REVIEWED
        run = add_session(name="Untitled", agent_profile_id=scout.id)
        automation = Automation(
            user_id=user.id,
            title="Weekday PR check",
            prompt="go",
            machine_id=machine.id,
            directory="~/vicoa/agents/scout",
            session_config={"agent": "claude"},
            agent_profile_id=scout.id,
            schedule_kind="once",
        )
        test_db.add(automation)
        test_db.flush()
        test_db.add(
            AutomationRun(
                automation_id=automation.id,
                user_id=user.id,
                agent_instance_id=run.id,
                status="fired",
            )
        )
        test_db.commit()

        response = self._report(client, run)

        assert response.json() == {"chat_session_id": str(chat.id)}
        [line] = _said(test_db, chat)
        assert line.content == "2 PRs wait on you"
        assert _metadata(line)["agent_report"] == {
            "session_id": str(run.id),
            "title": "Weekday PR check",
            "automation_id": str(automation.id),
        }
        assert test_db.get(AgentInstance, chat.id).status == AgentStatus.AWAITING_INPUT
        assert pushes == [(chat.id, "2 PRs wait on you")]

    def test_a_turn_in_the_chat_keeps_running(
        self, client, test_db, scout, chat, add_session
    ):
        chat.status = AgentStatus.ACTIVE
        run = add_session(agent_profile_id=scout.id)
        assert self._report(client, run).status_code == 200
        test_db.expire_all()
        assert test_db.get(AgentInstance, chat.id).status == AgentStatus.ACTIVE

    def test_no_chat_to_report_to(self, client, scout, chat, add_session, test_db):
        run = add_session(agent_profile_id=scout.id)
        assert self._report(client, chat).status_code == 409
        chat.status = AgentStatus.DELETED
        test_db.commit()
        assert self._report(client, run).status_code == 409


class TestPaused:
    @pytest.fixture(autouse=True)
    def paused(self, test_db, user, scout) -> AgentChat:
        row = ensure_chat(test_db, user.id, scout)
        row.paused_at = datetime.now(timezone.utc)
        test_db.commit()
        return row

    def _due(self, test_db, user, machine, **target) -> Automation:
        row = Automation(
            user_id=user.id,
            title="nightly",
            prompt="go",
            machine_id=machine.id,
            directory="/repo",
            session_config={"agent": "claude"},
            schedule_kind="once",
            timezone="UTC",
            enabled=True,
            next_run_at=datetime.now(timezone.utc) - timedelta(minutes=1),
            **target,
        )
        test_db.add(row)
        test_db.commit()
        return row

    @pytest.mark.parametrize("target", ["agent", "chat"])
    async def test_its_schedules_skip(
        self, test_db, user, machine, scout, chat, monkeypatch, target
    ):
        automation = self._due(
            test_db,
            user,
            machine,
            **(
                {"agent_profile_id": scout.id}
                if target == "agent"
                else {"agent_instance_id": chat.id}
            ),
        )
        monkeypatch.setattr(
            loop, "dispatch_automation", lambda **_: pytest.fail("it ran")
        )

        [row] = loop._claim_due_blocking()
        await loop.AutomationScheduler()._process_row(row)

        [run] = (
            test_db.query(AutomationRun).filter_by(automation_id=automation.id).all()
        )
        assert (run.status, run.detail) == ("skipped", "Scout is paused")

    def test_others_run(self, test_db, user, machine):
        other = AgentProfile(user_id=user.id, name="Quill", agent="claude")
        test_db.add(other)
        test_db.commit()
        self._due(test_db, user, machine, agent_profile_id=other.id)
        self._due(test_db, user, machine)
        assert [r["paused_agent"] for r in loop._claim_due_blocking()] == [None, None]


@pytest.mark.parametrize(
    ("path", "home_dir", "name"),
    [
        ("~/vicoa/agents/scout", None, "scout"),
        ("/Users/me/vicoa/agents/scout/notes", "/Users/me", "scout"),
        ("/home/me/vicoa/agents/scout", None, "scout"),
        ("C:\\Users\\me\\vicoa\\agents\\scout", "C:\\Users\\me", "scout"),
        ("~/vicoa/agents", None, None),
        ("/Users/me/src/vicoa/agents/scout", "/Users/me", None),
        ("~/src/app", None, None),
        (None, None, None),
    ],
)
def test_which_folders_are_an_agents(path, home_dir, name):
    assert home_name_in(path, home_dir) == name
