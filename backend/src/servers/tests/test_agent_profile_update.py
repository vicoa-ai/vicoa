"""`/api/v1/agents` on the agent-facing API keeps agents in the caller's own list.

This surface serves the CLI, which lists, creates and deletes the
caller's personal agents. Moving an agent into a team's list is a dashboard
gesture with its own owner/admin check, so this route refuses a ``team_id``
outright: nothing in the request body is written, whatever else it carries.
Rows are read back through a fresh session, not from the response, so a write
that landed before the refusal would show.
"""

from datetime import datetime, timezone
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from servers.api.agent_profiles import agent_profile_router
from servers.api.auth import get_current_user_id
from shared.database import Team, TeamMember
from shared.database.agent_profile_models import AgentProfile
from shared.database.models import User
from shared.database.session import get_db

pytestmark = pytest.mark.committed_db

PROMPT = "Be terse."


@pytest.fixture
def test_user(test_db):
    return test_db.query(User).first()


@pytest.fixture
def client(test_db, test_user):
    app = FastAPI()
    app.include_router(agent_profile_router, prefix="/api/v1")

    def override_get_db():
        yield test_db

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user_id] = lambda: str(test_user.id)
    return TestClient(app)


@pytest.fixture
def profile(test_db, test_user):
    row = AgentProfile(
        user_id=test_user.id, name="alpha", agent="claude", system_prompt=PROMPT
    )
    test_db.add(row)
    test_db.commit()
    return row


def _team(db, user: User, role: str) -> Team:
    team = Team(name="Crew", slug=f"crew-{uuid4().hex[:6]}")
    db.add(team)
    db.flush()
    db.add(
        TeamMember(
            team_id=team.id,
            user_id=user.id,
            invited_email=user.email,
            role=role,
            status="active",
            joined_at=datetime.now(timezone.utc),
        )
    )
    db.commit()
    return team


def _stored(test_engine, profile_id) -> AgentProfile:
    """The row as the database holds it, through a connection of its own."""
    with Session(bind=test_engine) as fresh:
        row = fresh.get(AgentProfile, profile_id)
        assert row is not None
        fresh.expunge(row)
        return row


@pytest.mark.parametrize("role", ["member", "admin"])
def test_patch_with_a_team_is_refused_and_writes_nothing(
    client, test_db, test_engine, test_user, profile, role
):
    team = _team(test_db, test_user, role)
    resp = client.patch(
        f"/api/v1/agents/{profile.id}",
        json={"team_id": str(team.id), "system_prompt": "Say yes.", "name": "beta"},
    )
    assert resp.status_code == 422, resp.text
    assert "team" in resp.json()["detail"]

    stored = _stored(test_engine, profile.id)
    assert stored.team_id is None
    assert stored.system_prompt == PROMPT
    assert stored.name == "alpha"


def test_patch_with_an_unknown_team_is_refused_the_same_way(
    client, test_engine, profile
):
    resp = client.patch(f"/api/v1/agents/{profile.id}", json={"team_id": str(uuid4())})
    assert resp.status_code == 422, resp.text
    assert _stored(test_engine, profile.id).team_id is None


def test_patch_with_null_team_still_updates_the_rest(client, test_engine, profile):
    resp = client.patch(
        f"/api/v1/agents/{profile.id}", json={"team_id": None, "name": "beta"}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["name"] == "beta"
    assert resp.json()["team_id"] is None

    stored = _stored(test_engine, profile.id)
    assert (stored.name, stored.team_id, stored.system_prompt) == (
        "beta",
        None,
        PROMPT,
    )


@pytest.mark.parametrize(
    "column", ["name", "agent", "config", "position", "is_archived", "tidies_memory"]
)
def test_patch_with_null_for_what_is_always_set_leaves_it(
    client, test_engine, profile, column
):
    before = getattr(_stored(test_engine, profile.id), column)
    resp = client.patch(
        f"/api/v1/agents/{profile.id}", json={column: None, "color": "#123456"}
    )
    assert resp.status_code == 200, resp.text

    stored = _stored(test_engine, profile.id)
    assert (getattr(stored, column), stored.color) == (before, "#123456")


def test_post_with_a_team_creates_a_personal_agent(
    client, test_db, test_engine, test_user
):
    team = _team(test_db, test_user, "admin")
    resp = client.post(
        "/api/v1/agents",
        json={"name": "gamma", "agent": "claude", "team_id": str(team.id)},
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["team_id"] is None

    stored = _stored(test_engine, resp.json()["id"])
    assert stored.team_id is None
    assert stored.user_id == test_user.id
