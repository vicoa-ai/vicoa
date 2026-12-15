from collections.abc import Iterator
from datetime import datetime, timezone
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from backend.api.slash_commands import router as dashboard_router
from backend.auth.dependencies import get_current_user
from servers.api.auth import get_current_user_id
from servers.api.routers import agent_router
from shared.database.models import SlashCommands, User
from shared.database.session import get_db

SCANNED = {"ship": {"description": "Ship it", "kind": "skill"}}


class Clients:
    def __init__(self, db: Session, user: User) -> None:
        self.db = db
        self.user = user

        def same_db() -> Iterator[Session]:
            yield db

        agent_app = FastAPI()
        agent_app.include_router(agent_router, prefix="/api/v1")
        agent_app.dependency_overrides[get_db] = same_db
        agent_app.dependency_overrides[get_current_user_id] = lambda: str(self.user.id)
        self.agent = TestClient(agent_app)

        dashboard_app = FastAPI()
        dashboard_app.include_router(dashboard_router, prefix="/api/v1")
        dashboard_app.dependency_overrides[get_db] = same_db
        dashboard_app.dependency_overrides[get_current_user] = lambda: self.user
        self.dashboard = TestClient(dashboard_app)

    def sync(self, agent_type: str, *names: str) -> int:
        response = self.agent.post(
            "/api/v1/commands/sync",
            json={
                "agent_type": agent_type,
                "commands": {name: {"description": f"Run {name}"} for name in names},
            },
        )
        return response.status_code

    def read(self, agent_type: str) -> tuple[str, list[str]]:
        response = self.dashboard.get(f"/api/v1/commands/{agent_type}")
        assert response.status_code == 200, response.text
        body = response.json()
        return body["agent_type"], [command["name"] for command in body["commands"]]

    def read_list(self, agent_type: str) -> list[tuple[str, list[str]]]:
        response = self.dashboard.get(
            "/api/v1/commands", params={"agent_type": agent_type}
        )
        assert response.status_code == 200, response.text
        return [
            (row["agent_type"], [command["name"] for command in row["commands"]])
            for row in response.json()
        ]

    def rows(self) -> dict[str, dict[str, dict[str, str]]]:
        self.db.expire_all()
        rows = self.db.query(SlashCommands).filter_by(user_id=self.user.id)
        return {row.agent_type: row.commands for row in rows}


@pytest.fixture
def clients(test_db: Session) -> Clients:
    return Clients(test_db, test_db.query(User).one())


@pytest.mark.parametrize(
    ("sent", "agent_id", "squashed"),
    [
        ("Copilot CLI", "copilot", "copilotcli"),
        ("Cursor", "cursor", "cursor"),
        ("Gemini CLI", "gemini", "geminicli"),
        ("Kimi CLI", "kimi", "kimicli"),
        ("Hermes", "hermes", "hermes"),
        ("OpenCode", "opencode", "opencode"),
        ("pi", "pi", "pi"),
        ("omp", "omp", "ohmypi"),
        ("Auggie CLI", "auggie", "auggiecli"),
    ],
)
def test_an_agents_commands_are_stored_under_its_catalog_id(
    clients: Clients, sent: str, agent_id: str, squashed: str
) -> None:
    assert clients.sync(sent, "review") == 200

    assert list(clients.rows()) == [agent_id]
    for name in (agent_id, sent, squashed):
        assert clients.read(name) == (agent_id, ["review"])
        assert clients.read_list(name) == [(agent_id, ["review"])]


def test_the_display_name_and_the_id_replace_one_list(clients: Clients) -> None:
    assert clients.sync("Copilot CLI", "old") == 200
    assert clients.sync("copilot", "new") == 200

    assert list(clients.rows()) == ["copilot"]
    assert clients.read("copilot") == ("copilot", ["new"])


def test_a_user_defined_agent_gets_its_own_list(clients: Clients) -> None:
    assert clients.sync("copilot", "review") == 200
    assert clients.sync("My Agent", "deploy") == 200

    assert clients.read("My Agent") == ("my agent", ["deploy"])
    assert clients.read("copilot") == ("copilot", ["review"])


@pytest.mark.parametrize("agent_type", ["", "   ", "x" * 51])
def test_a_name_that_cannot_be_stored_is_refused(
    clients: Clients, agent_type: str
) -> None:
    assert clients.sync(agent_type, "review") == 422
    assert clients.rows() == {}


def test_a_50_character_name_is_stored(clients: Clients) -> None:
    assert clients.sync("x" * 50, "review") == 200
    assert list(clients.rows()) == ["x" * 50]


def test_a_name_with_a_nul_is_stored(clients: Clients) -> None:
    assert clients.sync("my\x00agent", "review") == 200
    assert list(clients.rows()) == ["my�agent"]


def test_another_user_does_not_see_the_commands(clients: Clients) -> None:
    assert clients.sync("Copilot CLI", "review") == 200
    assert clients.sync("My Agent", "deploy") == 200

    now = datetime.now(timezone.utc)
    other = User(id=uuid4(), email="other@example.com", created_at=now, updated_at=now)
    clients.db.add(other)
    clients.db.commit()
    clients.user = other

    assert clients.read("copilot") == ("copilot", [])
    assert clients.read("My Agent") == ("my agent", [])
    assert clients.read_list("Copilot CLI") == []


@pytest.mark.parametrize("agent_id", ["claude", "codex"])
def test_the_scanned_agents_sync_under_their_id(
    clients: Clients, agent_id: str
) -> None:
    assert clients.sync(agent_id, "review") == 200
    assert clients.read(agent_id) == (agent_id, ["review"])


@pytest.mark.parametrize("name", ["Claude", "Claude Code", "Codex", " claude"])
def test_another_spelling_cannot_replace_a_scanned_list(
    clients: Clients, name: str
) -> None:
    for agent_id in ("claude", "codex"):
        clients.db.add(
            SlashCommands(
                user_id=clients.user.id, agent_type=agent_id, commands=SCANNED
            )
        )
    clients.db.commit()

    assert clients.sync(name, "review") == 422
    assert clients.rows() == {"claude": SCANNED, "codex": SCANNED}
