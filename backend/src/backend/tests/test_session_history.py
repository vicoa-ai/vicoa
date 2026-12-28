from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest

from shared.database import (
    AgentInstance,
    AgentType,
    Message,
    Project,
    ProjectGrant,
    SenderType,
    User,
)
from shared.database.automation_models import Automation, AutomationRun
from shared.database.enums import AgentStatus

URL = "/api/v1/agent-instances/history"
NOW = datetime(2026, 12, 27, 12, 0, tzinfo=timezone.utc)


def _agent(db, user: User, name: str) -> AgentType:
    agent = AgentType(id=uuid4(), user_id=user.id, name=name, is_active=True)
    db.add(agent)
    db.flush()
    return agent


def _project(db, user: User, name: str) -> Project:
    project = Project(id=uuid4(), user_id=user.id, name=name)
    db.add(project)
    db.flush()
    return project


def _session(
    db,
    agent: AgentType,
    name: str | None,
    *,
    days_ago: float,
    status: AgentStatus = AgentStatus.COMPLETED,
    project: Project | None = None,
    folder: str | None = None,
    said: str | None = "hello",
) -> AgentInstance:
    instance = AgentInstance(
        id=uuid4(),
        agent_type_id=agent.id,
        user_id=agent.user_id,
        name=name,
        status=status,
        project=folder,
        project_id=project.id if project else None,
        started_at=NOW - timedelta(days=days_ago, hours=1),
    )
    db.add(instance)
    db.flush()
    if said is not None:
        db.add(
            Message(
                agent_instance_id=instance.id,
                sender_type=SenderType.AGENT,
                content=said,
                created_at=NOW - timedelta(days=days_ago),
            )
        )
        db.flush()
    return instance


@pytest.fixture
def claude(test_db, test_user) -> AgentType:
    return _agent(test_db, test_user, "claude code")


def _names(response) -> list[str | None]:
    assert response.status_code == 200, response.text
    return [item["name"] for item in response.json()["items"]]


def test_orders_by_the_newest_message_not_by_when_the_row_changed(
    authenticated_client, test_db, claude
):
    _session(test_db, claude, "yesterday", days_ago=1)
    _session(
        test_db, claude, "imported", days_ago=40, status=AgentStatus.REVIEWED
    ).updated_at = datetime.now(timezone.utc)
    _session(test_db, claude, "open", days_ago=0, status=AgentStatus.ACTIVE)
    _session(test_db, claude, "never spoke", days_ago=5, said=None)
    test_db.commit()

    response = authenticated_client.get(URL)

    assert _names(response) == ["open", "yesterday", "never spoke", "imported"]
    assert response.json()["items"][1]["last_active_at"] == "2026-12-26T12:00:00Z"
    assert response.json()["next_cursor"] is None


def test_pages_by_cursor_even_when_sessions_share_a_time(
    authenticated_client, test_db, claude
):
    for index in range(5):
        _session(test_db, claude, f"s{index}", days_ago=3)
    test_db.commit()

    seen: list[str | None] = []
    cursor: str | None = None
    for _ in range(3):
        params = {"limit": 2, **({"cursor": cursor} if cursor else {})}
        response = authenticated_client.get(URL, params=params)
        seen += _names(response)
        cursor = response.json()["next_cursor"]

    assert sorted(name for name in seen if name) == ["s0", "s1", "s2", "s3", "s4"]
    assert cursor is None


def test_a_broken_cursor_is_a_400(authenticated_client):
    assert authenticated_client.get(URL, params={"cursor": "x"}).status_code == 400


def test_filters(authenticated_client, test_db, test_user, claude):
    codex = _agent(test_db, test_user, "codex")
    shop = _project(test_db, test_user, "Shop")
    _session(test_db, claude, "Fix the tax total", days_ago=1, project=shop)
    _session(
        test_db,
        codex,
        "Add tax to the invoice",
        days_ago=2,
        project=shop,
        status=AgentStatus.AWAITING_INPUT,
    )
    _session(test_db, codex, "Write docs", days_ago=3)
    test_db.commit()

    def names(**params) -> list[str | None]:
        return _names(authenticated_client.get(URL, params=params))

    assert names(project_id=str(shop.id)) == [
        "Fix the tax total",
        "Add tax to the invoice",
    ]
    assert names(archived_only=True) == ["Fix the tax total", "Write docs"]
    assert names(agent="codex") == ["Add tax to the invoice", "Write docs"]
    assert names(agent=["codex", "claude code"], q="TOTAL fix") == ["Fix the tax total"]


def test_search_matches_the_folder_only_in_the_list_of_every_project(
    authenticated_client, test_db, test_user, claude
):
    shop = _project(test_db, test_user, "Shop")
    _session(
        test_db, claude, "Write docs", days_ago=1, project=shop, folder="~/work/tax"
    )
    test_db.commit()

    def names(**params) -> list[str | None]:
        return _names(authenticated_client.get(URL, params=params))

    assert names(q="tax") == ["Write docs"]
    assert names(q="tax", project_id=str(shop.id)) == []


def test_lists_the_agents_the_other_filters_leave_out(
    authenticated_client, test_db, test_user, claude
):
    codex = _agent(test_db, test_user, "codex")
    _agent(test_db, test_user, "never used")
    shop = _project(test_db, test_user, "Shop")
    _session(test_db, claude, "one", days_ago=1, project=shop)
    _session(test_db, codex, "two", days_ago=1)
    test_db.commit()

    def agents(**params) -> list[str]:
        return authenticated_client.get(URL, params=params).json()["agents"]

    assert agents(agent="codex", q="two") == ["claude code", "codex"]
    assert agents(project_id=str(shop.id)) == ["claude code", "codex"]


def test_an_unnamed_session_carries_what_it_is_titled_with(
    authenticated_client, test_db, claude
):
    _session(test_db, claude, None, days_ago=1, said="Rename the button")
    _session(test_db, claude, "Named", days_ago=2)
    test_db.commit()

    items = authenticated_client.get(URL).json()["items"]

    assert [item["latest_message"] for item in items] == ["Rename the button", None]


def test_carries_the_agents_own_id_for_a_session(
    authenticated_client, test_db, test_user, claude
):
    codex = _agent(test_db, test_user, "codex")
    _session(test_db, claude, "claude", days_ago=1)
    _session(test_db, codex, "codex", days_ago=2).instance_metadata = {
        "codex_thread_id": "thread-1"
    }
    test_db.commit()

    items = authenticated_client.get(URL).json()["items"]

    assert [item["native_session_id"] for item in items] == [None, "thread-1"]


def test_only_the_callers_own_sessions(authenticated_client, test_db, test_user):
    other = User(id=uuid4(), email="other@example.com", display_name="Other")
    test_db.add(other)
    test_db.flush()
    theirs = _project(test_db, other, "Theirs")
    test_db.add(
        ProjectGrant(
            project_id=theirs.id,
            principal_type="user",
            principal_id=test_user.id,
            role="admin",
            granted_by_user_id=other.id,
        )
    )
    _session(
        test_db, _agent(test_db, other, "claude"), "secret", days_ago=1, project=theirs
    )
    test_db.commit()

    for params in ({}, {"project_id": str(theirs.id)}):
        body = authenticated_client.get(URL, params=params).json()
        assert body["items"] == []
        assert body["agents"] == []


def test_leaves_out_deleted_sessions(authenticated_client, test_db, claude):
    kept = _session(test_db, claude, "kept", days_ago=1)
    _session(test_db, claude, "gone", days_ago=1, status=AgentStatus.DELETED)
    test_db.commit()

    items = authenticated_client.get(URL).json()["items"]

    assert [UUID(item["id"]) for item in items] == [kept.id]


def test_the_runs_of_an_automation_are_marked(
    authenticated_client, test_db, test_user, claude
):
    run = _session(test_db, claude, "PR check", days_ago=1)
    standing = _session(test_db, claude, "Standing session", days_ago=2)
    _session(test_db, claude, "By hand", days_ago=3)
    for session, continued in ((run, None), (standing, standing.id)):
        automation = Automation(
            user_id=test_user.id,
            title="Every day",
            prompt="Look",
            directory="~/code/shop",
            session_config={"agent": "claude"},
            schedule_kind="once",
            agent_instance_id=continued,
        )
        test_db.add(automation)
        test_db.flush()
        test_db.add(
            AutomationRun(
                automation_id=automation.id,
                user_id=test_user.id,
                agent_instance_id=session.id,
                status="fired",
            )
        )
    test_db.commit()

    items = authenticated_client.get(URL).json()["items"]

    assert [(item["name"], item["is_scheduled"]) for item in items] == [
        ("PR check", True),
        ("Standing session", False),
        ("By hand", False),
    ]
