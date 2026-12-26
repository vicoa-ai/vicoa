"""Importing sessions started outside Vicoa (servers/api/session_imports.py).

Covers the two contracts the daemon and the CLI rely on: an import creates a
resumable session with its history in order and nothing queued as a prompt,
and both endpoints recognise a native session that is already in Vicoa, so the
list can mark it and a second import returns the same row. Importing that
session again appends what the transcript holds since, never a turn Vicoa
already has, and never as a prompt for the agent.
"""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, text

from protocol.agent_catalog import AGENT_CATALOG
from servers.api import routers as api_routers
from servers.api import session_imports
from servers.api.auth import get_current_user_id
from servers.api.routers import agent_router
from servers.api.session_imports import import_router
from servers.shared.db.queries import fetch_session_messages, get_queued_user_messages
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import (
    AgentInstance,
    AgentType,
    Machine,
    MachineAgentModels,
    Message,
    User,
)
from shared.database.session import get_db
from shared.database.task_models import Project, ProjectDirectory
from shared.session_resume import agent_session_handle
from vicoa.local_sessions import projects

BASE = datetime(2026, 11, 14, 9, 0, tzinfo=timezone.utc)


def _make_client(test_db, user_id) -> TestClient:
    app = FastAPI()
    app.include_router(import_router, prefix="/api/v1")

    def override_get_db():
        yield test_db

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user_id] = lambda: str(user_id)
    return TestClient(app)


@pytest.fixture
def user(test_db) -> User:
    return test_db.query(User).first()


@pytest.fixture
def client(test_db, user) -> TestClient:
    return _make_client(test_db, user.id)


def _machine(test_db, user_id) -> Machine:
    machine = Machine(id=uuid4(), user_id=user_id, hostname="mac-mini.local")
    test_db.add(machine)
    test_db.commit()
    return machine


@pytest.fixture
def machine(test_db, user) -> Machine:
    return _machine(test_db, user.id)


def _other_user(test_db) -> User:
    other = User(
        id=uuid4(),
        email=f"other-{uuid4().hex[:8]}@example.com",
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    test_db.add(other)
    test_db.commit()
    return other


def _payload(machine, agent="claude", native_id=None, **overrides):
    body = {
        "machine_id": str(machine.id),
        "agent": agent,
        "native_session_id": native_id or str(uuid4()),
        "project": "/Users/someone/projects/repo",
        "home_dir": "/Users/someone",
        "name": "Cap uploader retries",
        "source": "claude-desktop" if agent == "claude" else "codex_cli_rs",
        "source_label": "Claude desktop" if agent == "claude" else "Terminal",
        "messages": [
            {
                "sender": "user",
                "content": "Cap the retries",
                "created_at": BASE.isoformat(),
            },
            {
                "sender": "agent",
                "content": "Capped at 5.",
                "created_at": (BASE + timedelta(minutes=1)).isoformat(),
            },
        ],
    }
    body.update(overrides)
    return body


def _messages(test_db, instance_id):
    return (
        test_db.query(Message)
        .filter(Message.agent_instance_id == instance_id)
        .order_by(Message.created_at)
        .all()
    )


def _existing_instance(
    test_db,
    user_id,
    *,
    instance_id=None,
    machine=None,
    metadata=None,
    status=AgentStatus.AWAITING_INPUT,
):
    agent_type = test_db.query(AgentType).first()
    instance = AgentInstance(
        id=instance_id or uuid4(),
        agent_type_id=agent_type.id,
        user_id=user_id,
        status=status,
        machine_id=machine.id if machine else None,
        instance_metadata=metadata,
        started_at=datetime.now(timezone.utc),
    )
    test_db.add(instance)
    test_db.commit()
    return instance


class TestImportClaude:
    def test_creates_a_resumable_session_with_its_history(
        self, client, test_db, machine
    ):
        native_id = str(uuid4())
        response = client.post(
            "/api/v1/agent-instances/import",
            json=_payload(machine, native_id=native_id),
        )
        assert response.status_code == 200, response.text
        body = response.json()
        # Resume names Claude's transcript by the instance id.
        assert body == {
            "agent_instance_id": native_id,
            "created": True,
            "message_count": 2,
        }

        instance = test_db.get(AgentInstance, body["agent_instance_id"])
        assert instance.status == AgentStatus.REVIEWED
        assert instance.machine_id == machine.id
        assert instance.project == "/Users/someone/projects/repo"
        assert instance.session_config == {"agent": "claude"}
        assert instance.name == "Cap uploader retries"
        assert instance.instance_metadata["source"] == "app"
        imported_from = instance.instance_metadata["imported_from"]
        assert imported_from["source"] == "claude-desktop"
        assert imported_from["source_label"] == "Claude desktop"
        assert imported_from["native_session_id"] == native_id
        assert instance.started_at.replace(tzinfo=timezone.utc) == BASE

        rows = _messages(test_db, instance.id)
        assert [(m.sender_type, m.content) for m in rows] == [
            (SenderType.USER, "Cap the retries"),
            (SenderType.AGENT, "Capped at 5."),
        ]
        assert instance.last_read_message_id == rows[-1].id
        # The old prompt must not come back to the agent as a new one.
        assert get_queued_user_messages(test_db, instance.id) == []

    def test_a_second_import_returns_the_same_session(self, client, test_db, machine):
        payload = _payload(machine)
        first = client.post("/api/v1/agent-instances/import", json=payload).json()
        second = client.post("/api/v1/agent-instances/import", json=payload).json()
        assert second == {
            "agent_instance_id": first["agent_instance_id"],
            "created": False,
            "message_count": 0,
        }
        assert len(_messages(test_db, first["agent_instance_id"])) == 2

    def test_rejects_an_id_that_is_not_a_uuid(self, client, machine):
        response = client.post(
            "/api/v1/agent-instances/import",
            json=_payload(machine, native_id="not-a-uuid"),
        )
        assert response.status_code == 400

    def test_refuses_an_id_another_account_holds(self, client, test_db, machine):
        other = _other_user(test_db)
        taken = _existing_instance(test_db, other.id)
        response = client.post(
            "/api/v1/agent-instances/import",
            json=_payload(machine, native_id=str(taken.id)),
        )
        assert response.status_code == 409

    def test_reuses_a_row_the_user_deleted(self, client, test_db, user, machine):
        deleted = _existing_instance(test_db, user.id, status=AgentStatus.DELETED)
        response = client.post(
            "/api/v1/agent-instances/import",
            json=_payload(machine, native_id=str(deleted.id)),
        )
        assert response.status_code == 200, response.text
        assert response.json()["created"] is True
        test_db.refresh(deleted)
        assert deleted.status == AgentStatus.REVIEWED
        assert deleted.machine_id == machine.id
        assert len(_messages(test_db, deleted.id)) == 2


class TestImportCodex:
    def test_records_the_thread_id_resume_reads(self, client, test_db, machine):
        thread_id = str(uuid4())
        body = client.post(
            "/api/v1/agent-instances/import",
            json=_payload(machine, agent="codex", native_id=thread_id),
        ).json()
        assert body["created"] is True
        assert body["agent_instance_id"] != thread_id
        instance = test_db.get(AgentInstance, body["agent_instance_id"])
        assert instance.instance_metadata["codex_thread_id"] == thread_id
        assert instance.session_config == {"agent": "codex"}

        again = client.post(
            "/api/v1/agent-instances/import",
            json=_payload(machine, agent="codex", native_id=thread_id),
        ).json()
        assert again["agent_instance_id"] == body["agent_instance_id"]
        assert again["created"] is False


def test_the_daemon_asks_for_no_more_than_one_request_takes():
    assert projects._LOOKUP_CHUNK <= session_imports.MAX_LOOKUP_IDS
    assert projects._FOLDER_CHUNK <= session_imports.MAX_LOOKUP_FOLDERS


@pytest.mark.parametrize(
    ("agent", "native_id", "handle"),
    [
        ("opencode", "ses_e205c48d4ffenJVV3cH3", "acp_session_id"),
        ("antigravity", str(uuid4()), "antigravity_conversation_id"),
    ],
)
def test_other_agents_record_the_id_resume_reads(
    client, test_db, machine, agent, native_id, handle
):
    payload = _payload(machine, agent=agent, native_id=native_id)
    first = client.post("/api/v1/agent-instances/import", json=payload).json()
    assert first["created"] is True
    instance = test_db.get(AgentInstance, first["agent_instance_id"])
    assert instance.instance_metadata[handle] == native_id
    assert agent_session_handle(instance.instance_metadata) == native_id

    again = client.post("/api/v1/agent-instances/import", json=payload).json()
    assert again["agent_instance_id"] == first["agent_instance_id"]
    assert again["created"] is False


class TestImportedConfig:
    def _import(self, client, test_db, machine, config, agent="claude"):
        body = client.post(
            "/api/v1/agent-instances/import",
            json=_payload(machine, agent=agent, session_config=config),
        ).json()
        return test_db.get(AgentInstance, body["agent_instance_id"]).session_config

    def _machine_offers(self, test_db, machine, agent, models):
        test_db.add(
            MachineAgentModels(
                machine_id=machine.id,
                agent_type=agent,
                user_id=machine.user_id,
                models=models,
                models_hash="x",
            )
        )
        test_db.commit()

    def test_keeps_what_the_session_last_used(self, client, test_db, machine):
        self._machine_offers(
            test_db,
            machine,
            "claude",
            [
                {"id": "claude-sonnet-9", "label": "Sonnet 9", "is_default": True},
                {"id": "claude-haiku-9", "label": "Haiku 9", "efforts": ["low"]},
            ],
        )
        recorded = {
            "model": "claude-haiku-9-20261001",
            "thinking_effort": "low",
            "permission_mode": "bypassPermissions",
        }
        assert self._import(client, test_db, machine, recorded) == {
            "agent": "claude",
            "model": "claude-haiku-9",
            "thinking_effort": "low",
            "permission_mode": "bypassPermissions",
        }

    def test_a_model_no_longer_offered_becomes_the_default(
        self, client, test_db, machine
    ):
        self._machine_offers(
            test_db,
            machine,
            "codex",
            [
                {"id": "gpt-8", "label": "GPT-8", "efforts": ["low", "high"]},
                {
                    "id": "gpt-9",
                    "label": "GPT-9",
                    "efforts": ["low", "medium"],
                    "default_effort": "low",
                    "is_default": True,
                },
            ],
        )
        recorded = {"model": "gpt-5", "reasoning_effort": "xhigh"}
        assert self._import(client, test_db, machine, recorded, agent="codex") == {
            "agent": "codex",
            "model": "gpt-9",
            "reasoning_effort": "low",
            "permission_mode": "default",
        }

    def test_nothing_recorded_is_a_new_sessions_start(self, client, test_db, machine):
        config = self._import(client, test_db, machine, {})
        catalog = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        assert config["model"] == next(
            m["id"] for m in catalog["models"] if m.get("is_default")
        )
        assert config["thinking_effort"] == "high"
        assert config["permission_mode"] == "auto"

    def test_a_mode_vicoa_does_not_have_asks(self, client, test_db, machine):
        config = self._import(client, test_db, machine, {"permission_mode": "dontAsk"})
        assert config["permission_mode"] == "default"

    def test_a_new_model_survives_without_the_machines_list(
        self, client, test_db, machine
    ):
        config = self._import(client, test_db, machine, {"model": "claude-opus-99"})
        assert config["model"] == "claude-opus-99"

    @pytest.mark.parametrize(
        ("recorded", "shown"),
        [("plan", "plan"), ("my-agent", "build"), (None, "build")],
    )
    def test_opencode_keeps_its_variant_and_mode(
        self, client, test_db, machine, recorded, shown
    ):
        self._machine_offers(
            test_db,
            machine,
            "opencode",
            [
                {"id": "default", "label": "Default", "is_default": True},
                {"id": "acme/m1", "label": "Acme M1", "efforts": ["low", "high"]},
            ],
        )
        ran_with = {"model": "acme/m1", "thinking_effort": "low"}
        if recorded:
            ran_with["opencode_mode"] = recorded
        assert self._import(client, test_db, machine, ran_with, agent="opencode") == {
            "agent": "opencode",
            "model": "acme/m1",
            "thinking_effort": "low",
            "opencode_mode": shown,
        }

    def test_a_variant_survives_without_the_machines_list(
        self, client, test_db, machine
    ):
        ran_with = {"model": "acme/m1", "thinking_effort": "high"}
        config = self._import(client, test_db, machine, ran_with, agent="opencode")
        assert config["model"] == "acme/m1"
        assert config["thinking_effort"] == "high"

    def test_antigravity_keeps_its_model(self, client, test_db, machine):
        ran_with = {"model": "gemini-3.7-flash-low"}
        config = self._import(client, test_db, machine, ran_with, agent="antigravity")
        assert config == {
            "agent": "antigravity",
            "model": "gemini-3.7-flash-low",
            "permission_mode": "default",
        }


class TestImportProject:
    def _import(self, client, test_db, machine, **overrides) -> Project | None:
        body = client.post(
            "/api/v1/agent-instances/import",
            json=_payload(machine, **overrides),
        ).json()
        project_id = test_db.get(AgentInstance, body["agent_instance_id"]).project_id
        return test_db.get(Project, project_id) if project_id else None

    def _folder(self, test_db, project) -> str:
        return (
            test_db.query(ProjectDirectory.local_path)
            .filter(ProjectDirectory.project_id == project.id)
            .scalar()
        )

    def test_a_new_project_is_linked_to_the_folder_named(
        self, client, test_db, machine
    ):
        inner = self._import(
            client,
            test_db,
            machine,
            project="/Users/someone/notes/ideas",
            project_root="/Users/someone/notes",
        )
        assert inner is not None and inner.name == "notes"
        assert self._folder(test_db, inner) == "/Users/someone/notes"
        outer = self._import(client, test_db, machine, project="/Users/someone/notes")
        assert outer is not None and outer.id == inner.id

    def test_a_gone_folder_joins_a_project_but_makes_none(
        self, client, test_db, machine
    ):
        gone = {"project": "/Users/someone/wt/branch/repo", "folder_missing": True}
        assert self._import(client, test_db, machine, **gone) is None
        remote = "git@github.com:acme/repo.git"
        repo = self._import(
            client,
            test_db,
            machine,
            repo_root="/Users/someone/projects/repo",
            git_remote_url=remote,
        )
        joined = self._import(
            client,
            test_db,
            machine,
            **gone,
            git_remote_url="https://github.com/acme/repo",
        )
        assert repo is not None and joined is not None and joined.id == repo.id
        assert self._folder(test_db, repo) == "/Users/someone/projects/repo"

    def test_folder_projects_answers_where_an_import_would_land(
        self, client, test_db, machine
    ):
        repo = self._import(
            client,
            test_db,
            machine,
            repo_root="/Users/someone/projects/repo",
            git_remote_url="git@github.com:acme/repo.git",
        )
        assert repo is not None
        response = client.post(
            "/api/v1/agent-instances/folder-projects",
            json={
                "machine_id": str(machine.id),
                "home_dir": "/Users/someone",
                "folders": [
                    {"project": "~/elsewhere"},
                    {"project": "~/projects/repo/docs", "repo_root": "~/projects/repo"},
                    {
                        "project": "~/clone",
                        "repo_root": "~/clone",
                        "git_remote_url": "https://github.com/acme/repo",
                    },
                ],
            },
        )
        assert response.status_code == 200, response.text
        mine = {"id": str(repo.id), "name": "repo"}
        assert response.json() == {"projects": [None, mine, mine]}

    def test_folder_projects_of_another_users_machine(self, client, test_db):
        theirs = _machine(test_db, _other_user(test_db).id)
        response = client.post(
            "/api/v1/agent-instances/folder-projects",
            json={"machine_id": str(theirs.id), "folders": [{"project": "~/repo"}]},
        )
        assert response.status_code == 404


class TestImportValidation:
    def test_unsupported_agent(self, client, machine):
        response = client.post(
            "/api/v1/agent-instances/import", json=_payload(machine, agent="cursor")
        )
        assert response.status_code == 400

    def test_machine_of_another_user(self, client, test_db):
        foreign = _machine(test_db, _other_user(test_db).id)
        response = client.post("/api/v1/agent-instances/import", json=_payload(foreign))
        assert response.status_code == 404

    def test_equal_timestamps_keep_their_order(self, client, test_db, machine):
        same = BASE.isoformat()
        payload = _payload(
            machine,
            messages=[
                {"sender": "user", "content": "first", "created_at": same},
                {"sender": "agent", "content": "second", "created_at": same},
                {"sender": "agent", "content": "third", "created_at": same},
            ],
        )
        body = client.post("/api/v1/agent-instances/import", json=payload).json()
        rows = _messages(test_db, body["agent_instance_id"])
        assert [m.content for m in rows] == ["first", "second", "third"]
        assert rows[0].created_at < rows[1].created_at < rows[2].created_at

    def test_long_names_are_trimmed(self, client, test_db, machine):
        body = client.post(
            "/api/v1/agent-instances/import", json=_payload(machine, name="x" * 400)
        ).json()
        instance = test_db.get(AgentInstance, body["agent_instance_id"])
        assert len(instance.name) == 255


class TestNativeLookup:
    def _lookup(self, client, machine, agent, ids):
        response = client.post(
            "/api/v1/agent-instances/native-lookup",
            json={
                "machine_id": str(machine.id),
                "agent": agent,
                "native_session_ids": ids,
            },
        )
        assert response.status_code == 200, response.text
        return response.json()["matches"]

    def test_claude_matches_by_instance_id(self, client, test_db, user, machine):
        started_in_vicoa = _existing_instance(test_db, user.id, machine=machine)
        deleted = _existing_instance(test_db, user.id, status=AgentStatus.DELETED)
        unknown = str(uuid4())
        matches = self._lookup(
            client,
            machine,
            "claude",
            [str(started_in_vicoa.id), str(deleted.id), unknown, "junk"],
        )
        assert matches == {str(started_in_vicoa.id): str(started_in_vicoa.id)}

    def test_codex_matches_by_thread_id_on_that_machine(
        self, client, test_db, user, machine
    ):
        thread_id = str(uuid4())
        mine = _existing_instance(
            test_db, user.id, machine=machine, metadata={"codex_thread_id": thread_id}
        )
        other_machine = _machine(test_db, user.id)
        _existing_instance(
            test_db,
            user.id,
            machine=other_machine,
            metadata={"codex_thread_id": "elsewhere"},
        )
        assert self._lookup(client, machine, "codex", [thread_id, "elsewhere"]) == {
            thread_id: str(mine.id)
        }

    def test_codex_through_the_acp_adapter_counts(self, client, test_db, user, machine):
        thread_id = str(uuid4())
        via_acp = _existing_instance(
            test_db, user.id, machine=machine, metadata={"acp_session_id": thread_id}
        )
        assert self._lookup(client, machine, "codex", [thread_id]) == {
            thread_id: str(via_acp.id)
        }

    def test_other_users_sessions_never_match(self, client, test_db, machine):
        other = _other_user(test_db)
        theirs = _existing_instance(test_db, other.id)
        assert self._lookup(client, machine, "claude", [str(theirs.id)]) == {}

    def test_machine_of_another_user(self, client, test_db):
        foreign = _machine(test_db, _other_user(test_db).id)
        response = client.post(
            "/api/v1/agent-instances/native-lookup",
            json={
                "machine_id": str(foreign.id),
                "agent": "claude",
                "native_session_ids": [],
            },
        )
        assert response.status_code == 404


# ---------------------------------------------------------------------------
# Importing a session that is already in Vicoa
# ---------------------------------------------------------------------------


class _Sockets:
    """Stands in for `connection_manager`: records what got broadcast."""

    def __init__(self) -> None:
        self.broadcasts: list[tuple[dict, list[str]]] = []

    def broadcast_update(self, user_id: str, payload: dict, rooms: list[str]) -> None:
        self.broadcasts.append((payload, rooms))

    def is_session_connected(self, instance_id: str) -> bool:
        return False


def _turn(user: str, agent: str, at: datetime) -> list[dict]:
    return [
        {"sender": "user", "content": user, "created_at": at.isoformat()},
        {
            "sender": "agent",
            "content": agent,
            "created_at": (at + timedelta(seconds=30)).isoformat(),
        },
    ]


def _entry(sender: str, content: str, at: datetime) -> dict:
    return {"sender": sender, "content": content, "created_at": at.isoformat()}


class TestImportAgain:
    @pytest.fixture(autouse=True, params=["UTC", "Asia/Singapore"])
    def database_zone(self, request, test_db) -> str:
        """Every case on a database session in UTC and in another zone: the
        message and heartbeat times are columns with no time zone, which read
        back as the session zone's wall time. Undone with the test's
        transaction."""
        test_db.execute(text(f"SET TIME ZONE '{request.param}'"))
        return request.param

    @pytest.fixture
    def client(self, test_db, user, monkeypatch) -> TestClient:
        """Both routers: a turn run from Vicoa goes through the message routes."""
        monkeypatch.setattr(
            api_routers, "update_session_title_if_needed", lambda **_: None
        )
        app = FastAPI()
        app.include_router(agent_router, prefix="/api/v1")
        app.include_router(import_router, prefix="/api/v1")

        def override_get_db():
            yield test_db

        app.dependency_overrides[get_db] = override_get_db
        app.dependency_overrides[get_current_user_id] = lambda: str(user.id)
        return TestClient(app)

    @pytest.fixture
    def sockets(self, monkeypatch) -> _Sockets:
        fake = _Sockets()
        monkeypatch.setattr(api_routers, "connection_manager", fake)
        return fake

    def _import(self, client, payload, expect=200):
        response = client.post("/api/v1/agent-instances/import", json=payload)
        assert response.status_code == expect, response.text
        return response.json()

    def _two_new_turns(self, payload):
        later = BASE + timedelta(hours=1)
        return {
            **payload,
            "messages": payload["messages"]
            + _turn("Now the docs", "Docs updated.", later)
            + _turn(
                "And the changelog", "Changelog done.", later + timedelta(minutes=5)
            ),
        }

    def _vicoa_turn(self, client, test_db, instance_id, user_text, agent_text=None):
        """A turn run from Vicoa: stored through the routes the app and the
        runner use, then the runner gone (idle, its last beat long past)."""
        response = client.post(
            "/api/v1/messages/user",
            json={"agent_instance_id": instance_id, "content": user_text},
        )
        assert response.status_code == 200, response.text
        if agent_text is not None:
            response = client.post(
                "/api/v1/messages/agent",
                json={
                    "agent_instance_id": instance_id,
                    "content": agent_text,
                    "send_email": False,
                    "send_sms": False,
                    "send_push": False,
                },
            )
            assert response.status_code == 200, response.text
        instance = test_db.get(AgentInstance, instance_id)
        instance.status = AgentStatus.AWAITING_INPUT
        instance.last_heartbeat_at = datetime.now(timezone.utc) - timedelta(minutes=10)
        test_db.commit()
        test_db.expire_all()
        stored_at = func.timezone(func.current_setting("TimeZone"), Message.created_at)
        rows = (
            test_db.query(Message.content, stored_at)
            .filter(Message.agent_instance_id == instance_id)
            .all()
        )
        return {content: at.astimezone(timezone.utc) for content, at in rows}

    def test_appends_the_turns_run_since(self, client, test_db, user, machine, sockets):
        payload = _payload(machine)
        first = self._import(client, payload)
        instance_id = first["agent_instance_id"]

        body = self._import(client, self._two_new_turns(payload))
        assert body == {
            "agent_instance_id": instance_id,
            "created": False,
            "message_count": 4,
        }
        test_db.expire_all()
        rows = _messages(test_db, instance_id)
        assert [(m.sender_type, m.content) for m in rows] == [
            (SenderType.USER, "Cap the retries"),
            (SenderType.AGENT, "Capped at 5."),
            (SenderType.USER, "Now the docs"),
            (SenderType.AGENT, "Docs updated."),
            (SenderType.USER, "And the changelog"),
            (SenderType.AGENT, "Changelog done."),
        ]
        instance = test_db.get(AgentInstance, instance_id)
        assert instance.last_read_message_id == rows[-1].id

        appended = [
            (sent["body"]["sender_type"], rooms)
            for sent, rooms in sockets.broadcasts
            if sent["entity"] == "messages"
        ]
        assert [sender for sender, _ in appended] == ["USER", "AGENT"] * 2
        agent_room = f"user:{user.id}:session:{instance_id}"
        for _, rooms in appended:
            assert f"user:{user.id}:user-scoped" in rooms
            assert agent_room not in rooms
        assert get_queued_user_messages(test_db, instance.id) == []
        catch_up = fetch_session_messages(test_db, instance.id, None)
        assert catch_up.rows == []

    def test_nothing_new_appends_nothing(self, client, test_db, machine):
        payload = self._two_new_turns(_payload(machine))
        first = self._import(
            client, _payload(machine, native_id=payload["native_session_id"])
        )
        self._import(client, payload)
        again = self._import(client, payload)
        assert again == {
            "agent_instance_id": first["agent_instance_id"],
            "created": False,
            "message_count": 0,
        }
        assert len(_messages(test_db, first["agent_instance_id"])) == 6

    def test_pending_has_no_prompt_after_an_update(self, client, test_db, machine):
        payload = _payload(machine)
        instance_id = self._import(client, payload)["agent_instance_id"]
        self._import(client, self._two_new_turns(payload))
        test_db.expire_all()
        last_read = test_db.get(AgentInstance, instance_id).last_read_message_id
        response = client.get(
            "/api/v1/messages/pending",
            params={
                "agent_instance_id": instance_id,
                "last_read_message_id": str(last_read),
            },
        )
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "ok"
        assert response.json()["messages"] == []

    def test_a_turn_run_from_vicoa_is_not_appended_twice(
        self, client, test_db, machine
    ):
        payload = _payload(machine)
        instance_id = self._import(client, payload)["agent_instance_id"]
        stored = self._vicoa_turn(
            client, test_db, instance_id, "Add a test", "Added test_retry."
        )

        # The agent's own transcript has that turn too: the prompt a little
        # after Vicoa stored it, the reply a little before. Then a turn run in
        # the terminal.
        terminal = stored["Added test_retry."] + timedelta(minutes=10)
        messages = payload["messages"] + [
            _entry("user", "Add a test", stored["Add a test"] + timedelta(seconds=2)),
            _entry(
                "agent",
                "Added test_retry.",
                stored["Added test_retry."] - timedelta(seconds=1),
            ),
            *_turn("Run it", "It passes.", terminal),
        ]
        body = self._import(client, {**payload, "messages": messages})
        assert body["message_count"] == 2
        test_db.expire_all()
        assert [m.content for m in _messages(test_db, instance_id)] == [
            "Cap the retries",
            "Capped at 5.",
            "Add a test",
            "Added test_retry.",
            "Run it",
            "It passes.",
        ]

    def test_an_interrupted_turn_from_vicoa_is_not_appended(
        self, client, test_db, machine
    ):
        payload = _payload(machine)
        instance_id = self._import(client, payload)["agent_instance_id"]
        stored = self._vicoa_turn(client, test_db, instance_id, "Try the other fix")
        messages = payload["messages"] + [
            _entry(
                "user",
                "Try the other fix",
                stored["Try the other fix"] + timedelta(seconds=2),
            )
        ]
        body = self._import(client, {**payload, "messages": messages})
        assert body["message_count"] == 0
        assert len(_messages(test_db, instance_id)) == 3

    def test_a_prompt_typed_again_later_is_new(self, client, test_db, machine):
        payload = _payload(machine)
        instance_id = self._import(client, payload)["agent_instance_id"]
        stored = self._vicoa_turn(client, test_db, instance_id, "yes", "Done.")
        later = stored["Done."] + timedelta(minutes=2)
        messages = payload["messages"] + [
            _entry("user", "yes", stored["yes"] + timedelta(seconds=2)),
            _entry("agent", "Done.", stored["Done."] - timedelta(seconds=1)),
            *_turn("yes", "Done.", later),
        ]
        body = self._import(client, {**payload, "messages": messages})
        assert body["message_count"] == 2

    @pytest.mark.parametrize("running", [AgentStatus.ACTIVE, AgentStatus.STARTING])
    def test_a_session_running_in_vicoa_is_left_alone(
        self, client, test_db, machine, running
    ):
        payload = _payload(machine)
        instance_id = self._import(client, payload)["agent_instance_id"]
        instance = test_db.get(AgentInstance, instance_id)
        instance.status = running
        test_db.commit()
        response = client.post(
            "/api/v1/agent-instances/import", json=self._two_new_turns(payload)
        )
        assert response.status_code == 409
        assert "running in Vicoa" in response.json()["detail"]
        assert len(_messages(test_db, instance_id)) == 2

    def test_an_attached_idle_agent_is_left_alone(self, client, test_db, machine):
        payload = _payload(machine)
        instance_id = self._import(client, payload)["agent_instance_id"]
        instance = test_db.get(AgentInstance, instance_id)
        instance.last_heartbeat_at = datetime.now(timezone.utc)
        test_db.commit()
        self._import(client, self._two_new_turns(payload), expect=409)
        assert len(_messages(test_db, instance_id)) == 2

    def test_an_ended_session_takes_the_update(self, client, test_db, machine):
        """Ending a session stamps a last heartbeat; it is still not running."""
        payload = _payload(machine)
        instance_id = self._import(client, payload)["agent_instance_id"]
        instance = test_db.get(AgentInstance, instance_id)
        instance.status = AgentStatus.COMPLETED
        instance.last_heartbeat_at = datetime.now(timezone.utc)
        test_db.commit()
        assert self._import(client, self._two_new_turns(payload))["message_count"] == 4
        test_db.expire_all()
        assert test_db.get(AgentInstance, instance_id).status == AgentStatus.COMPLETED

    def test_keeps_what_vicoa_has_for_the_session(self, client, test_db, machine):
        payload = _payload(machine)
        instance_id = self._import(client, payload)["agent_instance_id"]
        instance = test_db.get(AgentInstance, instance_id)
        instance.name = "Renamed in Vicoa"
        metadata_before = dict(instance.instance_metadata)
        project_before = (instance.project, instance.project_id)
        test_db.commit()

        renamed = {**self._two_new_turns(payload), "name": "Another title"}
        assert self._import(client, renamed)["message_count"] == 4
        test_db.expire_all()
        instance = test_db.get(AgentInstance, instance_id)
        assert instance.name == "Renamed in Vicoa"
        assert instance.instance_metadata == metadata_before
        assert (instance.project, instance.project_id) == project_before
        assert instance.status == AgentStatus.REVIEWED

    def test_codex_by_its_thread_id(self, client, test_db, machine):
        payload = _payload(machine, agent="codex", native_id=str(uuid4()))
        instance_id = self._import(client, payload)["agent_instance_id"]
        assert instance_id != payload["native_session_id"]

        body = self._import(client, self._two_new_turns(payload))
        assert body == {
            "agent_instance_id": instance_id,
            "created": False,
            "message_count": 4,
        }
        test_db.expire_all()
        rows = _messages(test_db, instance_id)
        assert [m.content for m in rows][-2:] == [
            "And the changelog",
            "Changelog done.",
        ]
        instance = test_db.get(AgentInstance, instance_id)
        assert instance.last_read_message_id == rows[-1].id
