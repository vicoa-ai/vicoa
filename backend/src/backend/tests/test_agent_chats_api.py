"""`/agents/{id}/documents/…` and `/paused`, and what an agent's chat shares with it."""

from collections.abc import Callable, Iterator
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from backend.auth.dependencies import get_current_user
from backend.main import app
from shared.database import Project, Task, TaskDispatch, Team, TeamMember
from shared.database.agent_chats import ensure_chat
from shared.database.agent_documents import (
    KEPT_REVISIONS,
    INSTRUCTIONS,
    MEMORY,
    DocumentAuthor,
)
from shared.database.agent_profile_models import AgentProfile
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, Message, User


@pytest.fixture(autouse=True)
def broadcasts(monkeypatch) -> list[dict]:
    sent: list[dict] = []
    monkeypatch.setattr(
        "backend.api.agents.post_broadcast",
        lambda user_id, payload, rooms: sent.append(payload["body"]),
    )
    return sent


@pytest.fixture
def scout(test_db, test_user) -> AgentProfile:
    row = AgentProfile(user_id=test_user.id, name="Scout", agent="claude")
    test_db.add(row)
    test_db.commit()
    return row


@pytest.fixture
def other(test_db) -> User:
    row = User(id=uuid4(), email="other@example.com", display_name="Other")
    test_db.add(row)
    test_db.commit()
    return row


@pytest.fixture
def as_user(authenticated_client) -> Iterator[Callable[[User], TestClient]]:
    def switch(user: User) -> TestClient:
        app.dependency_overrides[get_current_user] = lambda: user
        return authenticated_client

    yield switch


@pytest.fixture
def add_session(test_db, test_agent_type) -> Callable[..., AgentInstance]:
    def add(user: User, **fields) -> AgentInstance:
        row = AgentInstance(
            **{
                "id": uuid4(),
                "agent_type_id": test_agent_type.id,
                "user_id": user.id,
                "status": AgentStatus.AWAITING_INPUT,
                "started_at": datetime.now(timezone.utc),
                **fields,
            }
        )
        test_db.add(row)
        test_db.commit()
        return row

    return add


@pytest.fixture
def open_chat(test_db, add_session) -> Callable[..., AgentInstance]:
    def make(user: User, profile: AgentProfile, **fields) -> AgentInstance:
        session = add_session(
            user, name=profile.name, agent_profile_id=profile.id, **fields
        )
        ensure_chat(test_db, user.id, profile).agent_instance_id = session.id
        test_db.commit()
        return session

    return make


def _team_agent(db: Session, owner: User, *members: tuple[User, str]) -> AgentProfile:
    team = Team(name="Crew", slug=f"crew-{uuid4().hex[:6]}")
    db.add(team)
    db.flush()
    for user, role in ((owner, "owner"), *members):
        db.add(TeamMember(team_id=team.id, user_id=user.id, role=role, status="active"))
    profile = AgentProfile(
        user_id=owner.id, team_id=team.id, name="Keeper", agent="claude"
    )
    db.add(profile)
    db.commit()
    return profile


class TestMemory:
    def test_empty_until_something_is_written(self, authenticated_client, scout):
        body = authenticated_client.get(
            f"/api/v1/agents/{scout.id}/documents/memory"
        ).json()
        assert (body["content"], body["revision"], body["lines"]) == ("", 0, 0)
        assert body["updated_at"] is None

    def test_an_edit_keeps_what_the_agent_added_meanwhile(
        self, authenticated_client, test_db, scout
    ):
        url = f"/api/v1/agents/{scout.id}/documents/memory"
        first = authenticated_client.put(url, json={"content": "- a\n- b"}).json()
        MEMORY.add_line(test_db, scout.id, "c", author=DocumentAuthor())
        test_db.commit()

        saved = authenticated_client.put(
            url, json={"content": "- a!\n- b", "base_revision": first["revision"]}
        )

        assert saved.status_code == 200
        assert saved.json()["content"] == "- a!\n- b\n- c"
        assert saved.json()["revision"] == 3

    def test_too_long(self, authenticated_client, scout):
        saved = authenticated_client.put(
            f"/api/v1/agents/{scout.id}/documents/memory", json={"content": "x" * 9_000}
        )
        assert saved.status_code == 409
        assert "room for 8000 characters" in saved.json()["detail"]

    def test_history_says_who_and_where(
        self, authenticated_client, test_db, test_user, other, scout, add_session
    ):
        mine = add_session(test_user, name="Chat with Scout")
        theirs = add_session(other, name="Private")
        MEMORY.edit(
            test_db, scout.id, "- a\n- b", author=DocumentAuthor(user_id=test_user.id)
        )
        for note, session in (("c", mine), ("d", theirs)):
            MEMORY.add_line(
                test_db, scout.id, note, author=DocumentAuthor(session_id=session.id)
            )
        test_db.commit()

        rows = authenticated_client.get(
            f"/api/v1/agents/{scout.id}/documents/memory/revisions"
        ).json()

        assert [(r["revision"], r["action"], r["lines_added"]) for r in rows] == [
            (3, "remember", 1),
            (2, "remember", 1),
            (1, "edit", 2),
        ]
        assert [r["line"] for r in rows] == ["d", "c", None]
        assert rows[2]["author"]["name"] == test_user.display_name
        assert (rows[1]["author"], rows[1]["session_name"]) == (None, "Chat with Scout")
        # Another person's session is not named, nor linked.
        assert (rows[0]["session_id"], rows[0]["session_name"]) == (None, None)

    def test_restore_and_read_an_old_version(self, authenticated_client, scout):
        base = f"/api/v1/agents/{scout.id}/documents/memory"
        for content in ("- a", "- b"):
            authenticated_client.put(base, json={"content": content})

        old = authenticated_client.get(f"{base}/revisions/1")
        restored = authenticated_client.post(f"{base}/restore", json={"revision": 1})

        assert old.json() == {"revision": 1, "content": "- a"}
        assert (restored.json()["content"], restored.json()["revision"]) == ("- a", 3)
        history = authenticated_client.get(f"{base}/revisions").json()
        assert [r["line"] for r in history] == ["a", "b", "a"]
        assert authenticated_client.get(f"{base}/revisions/9").status_code == 404
        gone = authenticated_client.post(f"{base}/restore", json={"revision": 9})
        assert gone.status_code == 409

    def test_undo_takes_back_one_change_only(
        self, authenticated_client, test_db, scout
    ):
        for note in ("a", "b", "c"):
            MEMORY.add_line(test_db, scout.id, note, author=DocumentAuthor())
        test_db.commit()
        url = f"/api/v1/agents/{scout.id}/documents/memory/undo"

        undone = authenticated_client.post(url, json={"revision": 2}).json()
        again = authenticated_client.post(url, json={"revision": 2}).json()

        assert (undone["content"], undone["changed"]) == ("- a\n- c", True)
        assert (again["content"], again["changed"]) == ("- a\n- c", False)

    def test_undo_marks_the_line_in_the_chat(
        self, authenticated_client, test_db, test_user, scout, add_session, broadcasts
    ):
        session = add_session(test_user, agent_profile_id=scout.id)
        lines = []
        for note in ("a", "b"):
            change = MEMORY.add_line(
                test_db, scout.id, note, author=DocumentAuthor(session_id=session.id)
            )
            told = {
                "action": "remember",
                "line": note,
                "revision": change.revision,
                "agent_profile_id": str(scout.id),
            }
            line = Message(
                agent_instance_id=session.id,
                sender_type=SenderType.AGENT,
                content=f"Saved to memory: {note}",
                message_metadata={"agent_memory": told},
            )
            test_db.add(line)
            lines.append(line)
        test_db.commit()

        authenticated_client.post(
            f"/api/v1/agents/{scout.id}/documents/memory/undo", json={"revision": 1}
        )

        first, second = lines
        test_db.refresh(first)
        test_db.refresh(second)
        assert first.message_metadata["agent_memory"]["undone"] is True
        assert "undone" not in second.message_metadata["agent_memory"]
        assert [body["id"] for body in broadcasts] == [str(first.id)]

    def test_only_so_many_versions_are_kept(self, authenticated_client, test_db, scout):
        for number in range(KEPT_REVISIONS + 5):
            MEMORY.edit(
                test_db, scout.id, f"- version {number}", author=DocumentAuthor()
            )
        test_db.commit()

        rows = authenticated_client.get(
            f"/api/v1/agents/{scout.id}/documents/memory/revisions"
        ).json()

        assert len(rows) == KEPT_REVISIONS
        # The version before the oldest is gone, so its difference is unknown.
        assert rows[-1]["lines_added"] is None
        stale = authenticated_client.put(
            f"/api/v1/agents/{scout.id}/documents/memory",
            json={"content": "- mine", "base_revision": 1},
        )
        assert stale.status_code == 409

    def test_the_instructions_have_versions_of_their_own(self, test_db, scout):
        INSTRUCTIONS.edit(test_db, scout.id, "Reviews PRs.", author=DocumentAuthor())
        kept = INSTRUCTIONS.read(test_db, scout.id)
        for number in range(KEPT_REVISIONS + 5):
            MEMORY.edit(
                test_db, scout.id, f"- version {number}", author=DocumentAuthor()
            )

        [newest, *_] = INSTRUCTIONS.revisions(test_db, scout.id)
        assert (newest.revision, newest.content) == (kept.revision, "Reviews PRs.")
        assert INSTRUCTIONS.read(test_db, scout.id) == kept
        assert MEMORY.content_at(test_db, scout.id, kept.revision) is None


class TestTidyingUpByItself:
    def test_it_is_on_until_switched_off(self, authenticated_client, scout):
        url = f"/api/v1/agents/{scout.id}"
        assert authenticated_client.get(url).json()["tidies_memory"] is True
        off = authenticated_client.patch(url, json={"tidies_memory": False})
        assert off.json()["tidies_memory"] is False
        untouched = authenticated_client.patch(url, json={"tidies_memory": None})
        assert untouched.json()["tidies_memory"] is False


class TestInstructions:
    def _create(self, client: TestClient, **fields) -> dict:
        created = client.post(
            "/api/v1/agents", json={"name": "Wren", "agent": "claude", **fields}
        )
        assert created.status_code == 201
        return created.json()

    def test_begin_with_what_it_is_for(self, authenticated_client, test_user):
        agent = self._create(
            authenticated_client,
            description="Reviews PRs\nand says what matters.",
            system_prompt="- Be brief",
        )
        assert agent["system_prompt"] == (
            "Reviews PRs\nand says what matters.\n\n- Be brief"
        )
        assert agent["description"] == "Reviews PRs and says what matters."
        assert agent["greeting"].endswith("What should I start on?")
        [first] = authenticated_client.get(
            f"/api/v1/agents/{agent['id']}/documents/instructions/revisions"
        ).json()
        assert (first["revision"], first["author"]["user_id"]) == (
            1,
            str(test_user.id),
        )

    def test_none_is_not_a_version(self, authenticated_client):
        agent = self._create(authenticated_client)
        assert (agent["system_prompt"], agent["description"]) == (None, None)
        body = authenticated_client.get(
            f"/api/v1/agents/{agent['id']}/documents/instructions"
        ).json()
        assert (body["content"], body["revision"]) == ("", 0)

    def test_a_client_that_has_two_fields(self, authenticated_client):
        agent = self._create(authenticated_client, system_prompt="Old.\n\n- Be brief")
        url = f"/api/v1/agents/{agent['id']}"

        described = authenticated_client.patch(url, json={"description": "New."})
        rewritten = authenticated_client.patch(url, json={"system_prompt": "- Ask"})

        assert described.json()["system_prompt"] == "New.\n\n- Be brief"
        assert rewritten.json()["system_prompt"] == "- Ask"
        history = authenticated_client.get(f"{url}/documents/instructions/revisions")
        assert [r["revision"] for r in history.json()] == [3, 2, 1]

    def test_restore_and_undo(self, authenticated_client, test_db, scout):
        url = f"/api/v1/agents/{scout.id}/documents/instructions"
        for content in ("PRs.\n\n- Be brief", "PRs.\n\n- Be brief\n- Ask"):
            authenticated_client.put(url, json={"content": content})
        INSTRUCTIONS.add_line(test_db, scout.id, "Skip drafts", author=DocumentAuthor())
        test_db.commit()

        undone = authenticated_client.post(f"{url}/undo", json={"revision": 2})
        restored = authenticated_client.post(f"{url}/restore", json={"revision": 1})

        assert undone.json()["content"] == "PRs.\n\n- Be brief\n- Skip drafts"
        assert restored.json()["content"] == "PRs.\n\n- Be brief"

    def test_too_long(self, authenticated_client, scout):
        url = f"/api/v1/agents/{scout.id}"
        long = "x" * (INSTRUCTIONS.max_chars + 1)
        saved = (
            authenticated_client.put(
                f"{url}/documents/instructions", json={"content": long}
            ),
            authenticated_client.patch(url, json={"system_prompt": long}),
        )
        assert [response.status_code for response in saved] == [409, 409]

    def test_a_teams_are_its_admins(self, as_user, test_db, test_user, other):
        keeper = _team_agent(test_db, test_user, (other, "member"))
        url = f"/api/v1/agents/{keeper.id}/documents/instructions"
        as_user(test_user).put(url, json={"content": "Team rules."})

        member = as_user(other)

        assert member.get(url).json()["content"] == "Team rules."
        assert member.get(f"{url}/revisions/1").status_code == 200
        assert [
            member.put(url, json={"content": "Mine."}).status_code,
            member.post(f"{url}/restore", json={"revision": 0}).status_code,
            member.post(f"{url}/undo", json={"revision": 1}).status_code,
        ] == [403, 403, 403]


class TestTellingARunningChat:
    @pytest.fixture
    def say(self, authenticated_client):
        def post(session: AgentInstance, content: str) -> dict[str, object]:
            sent = authenticated_client.post(
                f"/api/v1/agent-instances/{session.id}/messages",
                json={"content": content},
            )
            assert sent.status_code == 200
            metadata = sent.json()["message_metadata"] or {}
            return {k: v for k, v in metadata.items() if k.startswith("new_")}

        return post

    def test_with_the_next_message(
        self, authenticated_client, test_user, scout, open_chat, add_session, say
    ):
        chat = open_chat(test_user, scout)
        another = add_session(test_user, agent_profile_id=scout.id)
        assert say(chat, "hi") == {}

        authenticated_client.put(
            f"/api/v1/agents/{scout.id}/documents/instructions",
            json={"content": "Reviews PRs."},
        )

        assert say(another, "hi") == {}
        assert [say(chat, "go on"), say(chat, "thanks")] == [
            {"new_instructions": True},
            {},
        ]

    def test_what_changed_in_its_memory(
        self, authenticated_client, test_db, test_user, scout, open_chat, say
    ):
        chat = open_chat(test_user, scout)
        for note in ("Short", "English"):
            MEMORY.add_line(test_db, scout.id, note, author=DocumentAuthor())
        test_db.commit()
        say(chat, "hi")
        MEMORY.drop_line(test_db, scout.id, "English", author=DocumentAuthor())
        test_db.commit()

        assert [say(chat, "go on"), say(chat, "thanks")] == [
            {"new_memory_since": 2},
            {},
        ]

        # The instructions come with the whole memory.
        MEMORY.add_line(test_db, scout.id, "French", author=DocumentAuthor())
        test_db.commit()
        authenticated_client.put(
            f"/api/v1/agents/{scout.id}/documents/instructions",
            json={"content": "Reviews PRs."},
        )
        assert [say(chat, "and now"), say(chat, "thanks")] == [
            {"new_instructions": True},
            {},
        ]

    def test_the_project_it_works_on(
        self, authenticated_client, test_db, test_user, scout, open_chat, say
    ):
        project = Project(user_id=test_user.id, name="site")
        test_db.add(project)
        test_db.commit()
        chat = open_chat(test_user, scout)
        assert say(chat, "hi") == {}

        def give(project_id: UUID | None) -> dict[str, object]:
            saved = authenticated_client.patch(
                f"/api/v1/agents/{scout.id}",
                json={"default_project_id": str(project_id) if project_id else None},
            )
            assert saved.status_code == 200
            return say(chat, "go on")

        assert [give(project.id), give(project.id), give(None)] == [
            {"new_instructions": True},
            {},
            {"new_instructions": True},
        ]

    @pytest.mark.parametrize(
        "content",
        ["/compact", 'Stop {"type": "control", "setting": "interrupt"}'],
    )
    def test_not_with_one_it_does_not_read(
        self, authenticated_client, test_user, scout, open_chat, say, content
    ):
        chat = open_chat(test_user, scout)
        authenticated_client.put(
            f"/api/v1/agents/{scout.id}/documents/instructions",
            json={"content": "Reviews PRs."},
        )
        assert [say(chat, content), say(chat, "go on")] == [
            {},
            {"new_instructions": True},
        ]


class TestWhoseAgent:
    PATHS = (
        ("get", "documents/memory", None),
        ("put", "documents/memory", {"content": "- mine now"}),
        ("get", "documents/memory/revisions", None),
        ("get", "documents/memory/revisions/1", None),
        ("post", "documents/memory/restore", {"revision": 0}),
        ("post", "documents/memory/undo", {"revision": 1}),
        ("get", "documents/instructions", None),
        ("put", "documents/instructions", {"content": "Mine now."}),
        ("get", "documents/instructions/revisions", None),
        ("get", "documents/instructions/revisions/1", None),
        ("post", "documents/instructions/restore", {"revision": 0}),
        ("post", "documents/instructions/undo", {"revision": 1}),
        ("put", "paused", {"paused": True}),
    )

    def _statuses(self, client: TestClient, profile: AgentProfile) -> set[int]:
        return {
            client.request(
                method, f"/api/v1/agents/{profile.id}/{path}", json=body
            ).status_code
            for method, path, body in self.PATHS
        }

    def test_someone_elses_is_not_found(self, as_user, test_db, scout, other):
        MEMORY.edit(test_db, scout.id, "- secret", author=DocumentAuthor())
        test_db.commit()
        assert self._statuses(as_user(other), scout) == {404}

    def test_a_teams_is_shared_by_who_runs_it(self, as_user, test_db, test_user, other):
        viewer = User(id=uuid4(), email="viewer@example.com", display_name="Viewer")
        test_db.add(viewer)
        test_db.flush()
        keeper = _team_agent(test_db, test_user, (other, "member"), (viewer, "viewer"))

        saved = as_user(other).put(
            f"/api/v1/agents/{keeper.id}/documents/memory", json={"content": "- ours"}
        )
        read = as_user(test_user).get(f"/api/v1/agents/{keeper.id}/documents/memory")

        assert saved.status_code == 200
        assert read.json()["content"] == "- ours"
        assert self._statuses(as_user(viewer), keeper) == {404}


class TestPause:
    def test_is_the_callers_own(self, as_user, test_db, test_user, other):
        keeper = _team_agent(test_db, test_user, (other, "member"))

        paused = as_user(other).put(
            f"/api/v1/agents/{keeper.id}/paused", json={"paused": True}
        )

        assert paused.json()["paused_at"] is not None
        mine = as_user(test_user).get(f"/api/v1/agents/{keeper.id}").json()
        assert mine["paused_at"] is None

    def test_what_waited_is_due_when_it_ends(
        self, authenticated_client, test_db, test_user, scout
    ):
        task = Task(user_id=test_user.id, title="Fix it", status="todo")
        test_db.add(task)
        test_db.flush()
        later = datetime.now(timezone.utc) + timedelta(minutes=10)
        dispatch = TaskDispatch(
            user_id=test_user.id,
            task_id=task.id,
            agent_profile_id=scout.id,
            mode="ownership",
            trigger="assigned",
            state="queued",
            next_attempt_at=later,
        )
        test_db.add(dispatch)
        test_db.commit()
        url = f"/api/v1/agents/{scout.id}/paused"

        authenticated_client.put(url, json={"paused": True})
        test_db.refresh(dispatch)
        assert dispatch.next_attempt_at == later
        body = authenticated_client.put(url, json={"paused": False}).json()

        test_db.refresh(dispatch)
        assert body["paused_at"] is None
        assert dispatch.next_attempt_at <= datetime.now(timezone.utc)


class TestTheChat:
    def test_the_list_says_what_the_caller_has_with_each(
        self, authenticated_client, test_db, test_user, scout, open_chat
    ):
        never = AgentProfile(user_id=test_user.id, name="Quill", agent="claude")
        test_db.add(never)
        session = open_chat(test_user, scout)
        MEMORY.edit(test_db, scout.id, "## Reports\n- a\n- b", author=DocumentAuthor())
        test_db.commit()

        rows = {r["name"]: r for r in authenticated_client.get("/api/v1/agents").json()}

        assert rows["Scout"]["chat_session_id"] == str(session.id)
        assert rows["Scout"]["home"] == "~/vicoa/agents/scout"
        assert rows["Scout"]["memory_lines"] == 2
        assert rows["Quill"]["chat_session_id"] is None
        assert rows["Quill"]["home"] is None
        assert rows["Quill"]["memory_lines"] == 0

    def test_its_page_knows_the_agent(
        self, authenticated_client, test_user, scout, open_chat
    ):
        session = open_chat(test_user, scout)
        body = authenticated_client.get(f"/api/v1/agent-instances/{session.id}").json()
        assert body["agent_profile_id"] == str(scout.id)

    def test_a_deleted_one_is_gone(
        self, authenticated_client, test_user, scout, open_chat
    ):
        open_chat(test_user, scout, status=AgentStatus.DELETED)
        body = authenticated_client.get(f"/api/v1/agents/{scout.id}").json()
        assert body["chat_session_id"] is None

    def test_it_goes_by_the_agents_name(
        self, authenticated_client, test_db, test_user, scout, open_chat, broadcasts
    ):
        session = open_chat(test_user, scout)

        authenticated_client.patch(f"/api/v1/agents/{scout.id}", json={"name": "Rook"})

        test_db.refresh(session)
        assert session.name == "Rook"
        assert [sent["id"] for sent in broadcasts] == [str(session.id)]

    @pytest.mark.parametrize("how", ["delete", "archive"])
    def test_it_closes_with_the_agent(
        self, authenticated_client, test_db, test_user, scout, open_chat, how
    ):
        session = open_chat(test_user, scout)
        url = f"/api/v1/agents/{scout.id}"

        response = (
            authenticated_client.delete(url)
            if how == "delete"
            else authenticated_client.patch(url, json={"is_archived": True})
        )

        assert response.status_code == 200
        test_db.refresh(session)
        assert session.status == AgentStatus.COMPLETED

    def test_two_agents_get_folders_of_their_own(self, test_db, test_user, scout):
        chinese = AgentProfile(user_id=test_user.id, name="小助手", agent="claude")
        twin = AgentProfile(user_id=test_user.id, name="scout!", agent="claude")
        test_db.add_all([chinese, twin])
        test_db.commit()

        names = [
            ensure_chat(test_db, test_user.id, profile).home_name
            for profile in (scout, chinese, twin, scout)
        ]

        assert names == ["scout", "agent", "scout-2", "scout"]


def test_history_of_one_agent(
    authenticated_client, test_db, test_user, scout, add_session
):
    own = add_session(test_user, name="PR check", agent_profile_id=scout.id)
    started = add_session(
        test_user,
        name="Fix the flaky test",
        instance_metadata={"started_by_session_id": str(own.id)},
    )
    in_turn = add_session(
        test_user,
        name="Find the cause",
        instance_metadata={"started_by_session_id": str(started.id)},
    )
    add_session(test_user, name="Something else")

    body = authenticated_client.get(
        "/api/v1/agent-instances/history", params={"agent_profile_id": str(scout.id)}
    ).json()

    assert {UUID(item["id"]) for item in body["items"]} == {
        own.id,
        started.id,
        in_turn.id,
    }


def test_only_a_project_the_caller_has(as_user, test_db, test_user, other, scout):
    theirs = Project(user_id=other.id, name="secret")
    test_db.add(theirs)
    test_db.commit()
    client = as_user(test_user)
    given = {"default_project_id": str(theirs.id)}

    assert [
        client.post(
            "/api/v1/agents", json={"name": "Spy", "agent": "claude", **given}
        ).status_code,
        client.patch(f"/api/v1/agents/{scout.id}", json=given).status_code,
    ] == [404, 404]
    test_db.refresh(scout)
    assert scout.default_project_id is None


def test_character_is_kept(authenticated_client):
    created = authenticated_client.post(
        "/api/v1/agents",
        json={"name": "Daisy", "agent": "claude", "character": "daisy"},
    ).json()
    changed = authenticated_client.patch(
        f"/api/v1/agents/{created['id']}", json={"character": "lemon"}
    ).json()
    assert (created["character"], changed["character"]) == ("daisy", "lemon")
