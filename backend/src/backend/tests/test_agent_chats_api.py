"""`/agents/{id}/memory…` and `/paused`, and what an agent's chat shares with it."""

from collections.abc import Callable, Iterator
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from backend.auth.dependencies import get_current_user
from backend.main import app
from shared.database import Task, TaskDispatch, Team, TeamMember
from shared.database import agent_memory
from shared.database.agent_chats import ensure_chat
from shared.database.agent_memory import MemoryAuthor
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
        body = authenticated_client.get(f"/api/v1/agents/{scout.id}/memory").json()
        assert (body["content"], body["revision"], body["lines"]) == ("", 0, 0)
        assert body["updated_at"] is None

    def test_an_edit_keeps_what_the_agent_added_meanwhile(
        self, authenticated_client, test_db, scout
    ):
        url = f"/api/v1/agents/{scout.id}/memory"
        first = authenticated_client.put(url, json={"content": "- a\n- b"}).json()
        agent_memory.remember(test_db, scout.id, "c", author=MemoryAuthor())
        test_db.commit()

        saved = authenticated_client.put(
            url, json={"content": "- a!\n- b", "base_revision": first["revision"]}
        )

        assert saved.status_code == 200
        assert saved.json()["content"] == "- a!\n- b\n- c"
        assert saved.json()["revision"] == 3

    def test_too_long(self, authenticated_client, scout):
        saved = authenticated_client.put(
            f"/api/v1/agents/{scout.id}/memory", json={"content": "x" * 9_000}
        )
        assert saved.status_code == 409
        assert "at most 8000 characters" in saved.json()["detail"]

    def test_history_says_who_and_where(
        self, authenticated_client, test_db, test_user, other, scout, add_session
    ):
        mine = add_session(test_user, name="Chat with Scout")
        theirs = add_session(other, name="Private")
        agent_memory.edit(
            test_db, scout.id, "- a\n- b", author=MemoryAuthor(user_id=test_user.id)
        )
        for note, session in (("c", mine), ("d", theirs)):
            agent_memory.remember(
                test_db, scout.id, note, author=MemoryAuthor(session_id=session.id)
            )
        test_db.commit()

        rows = authenticated_client.get(
            f"/api/v1/agents/{scout.id}/memory/revisions"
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
        base = f"/api/v1/agents/{scout.id}/memory"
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
            agent_memory.remember(test_db, scout.id, note, author=MemoryAuthor())
        test_db.commit()
        url = f"/api/v1/agents/{scout.id}/memory/undo"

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
            change = agent_memory.remember(
                test_db, scout.id, note, author=MemoryAuthor(session_id=session.id)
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
                content=f"Remembered: {note}",
                message_metadata={"agent_memory": told},
            )
            test_db.add(line)
            lines.append(line)
        test_db.commit()

        authenticated_client.post(
            f"/api/v1/agents/{scout.id}/memory/undo", json={"revision": 1}
        )

        first, second = lines
        test_db.refresh(first)
        test_db.refresh(second)
        assert first.message_metadata["agent_memory"]["undone"] is True
        assert "undone" not in second.message_metadata["agent_memory"]
        assert [body["id"] for body in broadcasts] == [str(first.id)]

    def test_only_so_many_versions_are_kept(self, authenticated_client, test_db, scout):
        for number in range(agent_memory.KEPT_REVISIONS + 5):
            agent_memory.edit(
                test_db, scout.id, f"- version {number}", author=MemoryAuthor()
            )
        test_db.commit()

        rows = authenticated_client.get(
            f"/api/v1/agents/{scout.id}/memory/revisions"
        ).json()

        assert len(rows) == agent_memory.KEPT_REVISIONS
        # The version before the oldest is gone, so its difference is unknown.
        assert rows[-1]["lines_added"] is None
        stale = authenticated_client.put(
            f"/api/v1/agents/{scout.id}/memory",
            json={"content": "- mine", "base_revision": 1},
        )
        assert stale.status_code == 409


class TestWhoseAgent:
    PATHS = (
        ("get", "memory", None),
        ("put", "memory", {"content": "- mine now"}),
        ("get", "memory/revisions", None),
        ("get", "memory/revisions/1", None),
        ("post", "memory/restore", {"revision": 0}),
        ("post", "memory/undo", {"revision": 1}),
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
        agent_memory.edit(test_db, scout.id, "- secret", author=MemoryAuthor())
        test_db.commit()
        assert self._statuses(as_user(other), scout) == {404}

    def test_a_teams_is_shared_by_who_runs_it(self, as_user, test_db, test_user, other):
        viewer = User(id=uuid4(), email="viewer@example.com", display_name="Viewer")
        test_db.add(viewer)
        test_db.flush()
        keeper = _team_agent(test_db, test_user, (other, "member"), (viewer, "viewer"))

        saved = as_user(other).put(
            f"/api/v1/agents/{keeper.id}/memory", json={"content": "- ours"}
        )
        read = as_user(test_user).get(f"/api/v1/agents/{keeper.id}/memory")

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
        agent_memory.edit(
            test_db, scout.id, "## Reports\n- a\n- b", author=MemoryAuthor()
        )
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


def test_character_is_kept(authenticated_client):
    created = authenticated_client.post(
        "/api/v1/agents",
        json={"name": "Daisy", "agent": "claude", "character": "daisy"},
    ).json()
    changed = authenticated_client.patch(
        f"/api/v1/agents/{created['id']}", json={"character": "lemon"}
    ).json()
    assert (created["character"], changed["character"]) == ("daisy", "lemon")
