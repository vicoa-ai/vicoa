"""The authz matrix (collaboration plan §4): every (standing × endpoint) pair.

One world — an owner with a project, a task on it, a session in it, a
machine, an automation and an API key — and a *subject* who holds exactly one
kind of standing towards that owner. For every endpoint the human dashboard
exposes, the matrix asserts what that subject gets:

* ``invisible`` — 404, or a list that does not contain the object. The
  subject cannot tell the object exists.
* ``forbidden``  — 403. The subject can see it but their role is too low.
* ``allowed``    — 2xx.

A missed enforcement point is a cross-tenant data leak, so this is the single
test that must go red when a query forgets its lens. It deliberately drives
the real HTTP surface, not the query layer.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.auth.dependencies import (
    get_current_claims,
    get_current_user,
    get_optional_current_user,
)
from backend.main import app
from shared import access, storage
from shared.auth.tokens import TokenClaims
from shared.database import (
    GRANT_SCOPES,
    AgentInstance,
    AgentType,
    APIKey,
    Automation,
    Machine,
    Message,
    Project,
    ProjectDirectory,
    ProjectGrant,
    SenderType,
    Task,
    Team,
    TeamMember,
    User,
    UserInstanceAccess,
)
from shared.database.enums import AgentStatus, InstanceAccessLevel

# ---------------------------------------------------------------------------
# Subjects: every distinct standing a second user can have towards the owner.
#
# `tasks` / `sessions` / `automations` are the effective role the subject
# should resolve to in each area (None = invisible). `project` is the role for
# project-level settings, which any grant scope confers.
# ---------------------------------------------------------------------------

# (tasks, sessions, automations, project)
Standing = tuple[str | None, str | None, str | None, str | None]

SUBJECTS: dict[str, Standing] = {
    "stranger": (None, None, None, None),
    "viewer": ("viewer", "viewer", "viewer", "viewer"),
    "commenter": ("commenter", "commenter", "commenter", "commenter"),
    "editor": ("editor", "editor", "editor", "editor"),
    "admin": ("admin", "admin", "admin", "admin"),
    "owner": ("owner", "owner", "owner", "owner"),
    # A grant held by a team the subject is an ACTIVE member of.
    "team_grant_editor": ("editor", "editor", "editor", "editor"),
    # The same grant, but the subject's membership is still pending / was removed.
    "team_grant_editor_invited": (None, None, None, None),
    "team_grant_editor_removed": (None, None, None, None),
    # The project is team-owned; the subject's team role maps onto it.
    "team_project_member": ("editor", "editor", "editor", "editor"),
    "team_project_admin": ("admin", "admin", "admin", "admin"),
    "team_project_owner": ("owner", "owner", "owner", "owner"),
    # Scoped grants: the areas left out are invisible, the rest resolve normally.
    "sessions_only_editor": (None, "editor", None, "editor"),
    "tasks_only_admin": ("admin", None, None, "admin"),
    # An admin grant from before `automations` existed: it keeps administering
    # people (over tasks + sessions) but never saw the automations.
    "legacy_admin": ("admin", "admin", None, "admin"),
    # Legacy per-session share: READ ⇒ viewer on that session only, no project.
    "session_share_read": (None, "viewer", None, None),
    "session_share_write": (None, "editor", None, None),
}

RANK = access.ROLE_RANK


def expected_outcome(subject_role: str | None, minimum: str) -> str:
    if subject_role is None:
        return "invisible"
    if RANK[subject_role] < RANK[minimum]:
        return "forbidden"
    return "allowed"


# ---------------------------------------------------------------------------
# World
# ---------------------------------------------------------------------------


@dataclass
class World:
    owner: User
    subject: User
    project: Project
    task: Task
    instance: AgentInstance
    queued_message: Message
    owner_machine: Machine
    subject_machine: Machine
    automation: Automation
    api_key: APIKey
    share: UserInstanceAccess  # an existing share row on the instance, for DELETE
    # An existing grant to a third person, so PATCH/DELETE .../grants/{id}
    # have a target for every subject.
    bystander_grant: ProjectGrant


def _user(db, email: str, name: str) -> User:
    user = User(
        id=uuid4(),
        email=email,
        display_name=name,
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    db.add(user)
    db.flush()
    return user


def _machine(db, user: User, name: str) -> Machine:
    machine = Machine(user_id=user.id, display_name=name, hostname=f"{name}.local")
    db.add(machine)
    db.flush()
    return machine


def _team(db, name: str, members: list[tuple[User, str, str]]) -> Team:
    team = Team(name=name, slug=name.lower().replace(" ", "-"))
    db.add(team)
    db.flush()
    for user, role, status in members:
        db.add(
            TeamMember(
                team_id=team.id,
                user_id=user.id,
                invited_email=user.email,
                role=role,
                status=status,
                joined_at=datetime.now(timezone.utc) if status == "active" else None,
            )
        )
    db.flush()
    return team


def _grant(
    db,
    project: Project,
    *,
    principal_type: str,
    principal_id: UUID,
    role: str,
    scopes: list[str] | None = None,
    granted_by: User,
) -> ProjectGrant:
    grant = ProjectGrant(
        project_id=project.id,
        principal_type=principal_type,
        principal_id=principal_id,
        role=role,
        scopes=scopes or list(GRANT_SCOPES),
        granted_by_user_id=granted_by.id,
    )
    db.add(grant)
    db.flush()
    return grant


@pytest.fixture
def world(test_db, test_user, request) -> World:
    """Build the owner's world and give `subject` the standing named by the
    parametrized `subject` id."""
    subject_kind: str = request.param
    db = test_db
    owner = test_user

    project = Project(
        user_id=owner.id,
        name="Shared Board",
        key="SHB",
        task_counter=1,
        # So GET /icon has bytes to serve (storage is stubbed below).
        icon_image_uri="/api/v1/projects/x/icon",
        icon_source="user",
    )
    db.add(project)
    db.flush()
    task = Task(user_id=owner.id, project_id=project.id, number=1, title="Do the thing")
    db.add(task)

    agent_type = AgentType(user_id=owner.id, name="claude code", is_active=True)
    db.add(agent_type)
    db.flush()
    instance = AgentInstance(
        agent_type_id=agent_type.id,
        user_id=owner.id,
        project_id=project.id,
        status=AgentStatus.ACTIVE,
        started_at=datetime.now(timezone.utc),
    )
    db.add(instance)
    db.flush()
    queued = Message(
        agent_instance_id=instance.id,
        sender_type=SenderType.USER,
        sender_user_id=owner.id,
        content="queued",
        requires_user_input=False,
        message_metadata={"queue": {"status": "queued"}},
    )
    db.add(queued)

    owner_machine = _machine(db, owner, "owner-box")
    # The owner's checkout of the project, so the automation below files under
    # it and collaborators on the project can read it.
    db.add(
        ProjectDirectory(
            user_id=owner.id,
            project_id=project.id,
            machine_id=owner_machine.id,
            local_path="/tmp/repo",
        )
    )
    automation = Automation(
        user_id=owner.id,
        title="nightly",
        prompt="do it",
        machine_id=owner_machine.id,
        directory="/tmp/repo",
        session_config={"agent": "claude"},
        schedule_kind="once",
    )
    db.add(automation)
    api_key = APIKey(
        user_id=owner.id, name="cli", api_key_hash="hash", api_key="unused"
    )
    db.add(api_key)

    # A pre-existing share on the instance, so DELETE .../access/{id} has a
    # target for every subject.
    bystander = _user(db, "bystander@example.com", "Bystander")
    share = UserInstanceAccess(
        agent_instance_id=instance.id,
        shared_email=bystander.email,
        user_id=bystander.id,
        access=InstanceAccessLevel.READ,
        granted_by_user_id=owner.id,
    )
    db.add(share)
    # Without `automations`, so every grant administrator (the legacy admin
    # included) may change or revoke it; the extra floor a grant carrying it
    # adds is pinned in test_project_people.py.
    bystander_grant = _grant(
        db,
        project,
        principal_type="user",
        principal_id=bystander.id,
        role="viewer",
        scopes=["tasks", "sessions"],
        granted_by=owner,
    )

    if subject_kind == "owner":
        subject = owner
    else:
        subject = _user(db, "subject@example.com", "Subject")
    subject_machine = _machine(db, subject, "subject-box")

    if subject_kind in ("viewer", "commenter", "editor", "admin"):
        _grant(
            db,
            project,
            principal_type="user",
            principal_id=subject.id,
            role=subject_kind,
            granted_by=owner,
        )
    elif subject_kind == "sessions_only_editor":
        _grant(
            db,
            project,
            principal_type="user",
            principal_id=subject.id,
            role="editor",
            scopes=["sessions"],
            granted_by=owner,
        )
    elif subject_kind == "legacy_admin":
        _grant(
            db,
            project,
            principal_type="user",
            principal_id=subject.id,
            role="admin",
            scopes=["tasks", "sessions"],
            granted_by=owner,
        )
    elif subject_kind == "tasks_only_admin":
        _grant(
            db,
            project,
            principal_type="user",
            principal_id=subject.id,
            role="admin",
            scopes=["tasks"],
            granted_by=owner,
        )
    elif subject_kind.startswith("team_grant_editor"):
        status = {"": "active", "_invited": "invited", "_removed": "removed"}[
            subject_kind.removeprefix("team_grant_editor")
        ]
        team = _team(db, "Grantees", [(subject, "member", status)])
        _grant(
            db,
            project,
            principal_type="team",
            principal_id=team.id,
            role="editor",
            granted_by=owner,
        )
    elif subject_kind.startswith("team_project_"):
        subject_role = subject_kind.removeprefix("team_project_")
        owner_role = "member" if subject_role == "owner" else "owner"
        team = _team(
            db,
            "Crew",
            [(owner, owner_role, "active"), (subject, subject_role, "active")],
        )
        project.team_id = team.id
    elif subject_kind.startswith("session_share_"):
        level = (
            InstanceAccessLevel.WRITE
            if subject_kind.endswith("write")
            else InstanceAccessLevel.READ
        )
        db.add(
            UserInstanceAccess(
                agent_instance_id=instance.id,
                shared_email=subject.email,
                user_id=subject.id,
                access=level,
                granted_by_user_id=owner.id,
            )
        )
    elif subject_kind not in ("stranger", "owner"):
        raise AssertionError(f"unknown subject {subject_kind}")

    db.commit()
    for obj in (project, task, instance, queued, share, bystander_grant):
        db.refresh(obj)
    return World(
        owner=owner,
        subject=subject,
        project=project,
        task=task,
        instance=instance,
        queued_message=queued,
        owner_machine=owner_machine,
        subject_machine=subject_machine,
        automation=automation,
        api_key=api_key,
        share=share,
        bystander_grant=bystander_grant,
    )


@pytest.fixture
def subject_client(client, world) -> Iterator[TestClient]:
    """`client` authenticated as the world's subject."""
    subject = world.subject

    def override_user():
        return subject

    def override_claims():
        return TokenClaims(
            user_id=subject.id, email=subject.email, display_name=subject.display_name
        )

    app.dependency_overrides[get_current_user] = override_user
    app.dependency_overrides[get_optional_current_user] = override_user
    app.dependency_overrides[get_current_claims] = override_claims
    try:
        yield client
    finally:
        for dep in (get_current_user, get_optional_current_user, get_current_claims):
            app.dependency_overrides.pop(dep, None)


@pytest.fixture(autouse=True)
def _quiet_side_effects(monkeypatch):
    """Broadcasts and S3 are out of scope here; make them inert."""
    monkeypatch.setattr("backend.api.agents.post_broadcast", lambda *a, **k: None)
    monkeypatch.setattr(storage, "delete_object", lambda key: None)
    monkeypatch.setattr(storage, "download_object", lambda key: (b"png", "image/png"))
    monkeypatch.setattr(
        "backend.api.agents.update_session_title_if_needed", lambda **k: None
    )


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Endpoint:
    name: str
    area: str  # 'tasks' | 'sessions' | 'project' | 'grants' | 'automations' | 'owner_only'
    minimum: str
    call: Callable[[TestClient, World], httpx.Response]
    # For list endpoints: extract the ids the response exposes so "invisible"
    # can be asserted as absence rather than as a 404.
    listed_ids: Callable[[httpx.Response], set[str]] | None = None


def _ids(key: str = "id") -> Callable[[httpx.Response], set[str]]:
    def extract(response: httpx.Response) -> set[str]:
        body = response.json()
        items = body["items"] if isinstance(body, dict) and "items" in body else body
        return {str(item[key]) for item in items}

    return extract


def _search_task_ids(response: httpx.Response) -> set[str]:
    return {str(task["id"]) for task in response.json()["tasks"]}


ENDPOINTS: list[Endpoint] = [
    # --- project ------------------------------------------------------------
    Endpoint(
        "GET /projects",
        "project",
        "viewer",
        lambda c, w: c.get("/api/v1/projects"),
        listed_ids=_ids(),
    ),
    # The caller's own sidebar order: any visible project may be ranked (it
    # never touches the row), an invisible one is dropped from the echo.
    Endpoint(
        "PUT /projects/order",
        "project",
        "viewer",
        lambda c, w: c.put(
            "/api/v1/projects/order", json={"project_ids": [str(w.project.id)]}
        ),
        listed_ids=lambda r: {str(i) for i in r.json()["project_ids"]},
    ),
    # Following a shared project into the caller's own list: their view
    # only, never the project — any visible standing, like the order.
    Endpoint(
        "PUT /projects/{id}/follow",
        "project",
        "viewer",
        lambda c, w: c.put(f"/api/v1/projects/{w.project.id}/follow"),
    ),
    Endpoint(
        "DELETE /projects/{id}/follow",
        "project",
        "viewer",
        lambda c, w: c.delete(f"/api/v1/projects/{w.project.id}/follow"),
    ),
    Endpoint(
        "PATCH /projects/{id}",
        "project",
        "admin",
        lambda c, w: c.patch(
            f"/api/v1/projects/{w.project.id}", json={"name": "Renamed"}
        ),
    ),
    # Moving a project between owners ends the current owner's hold on it,
    # like deleting it. `team_id: null` = into the caller's personal space: a
    # no-op for the personal owner, a real move for a team's owner.
    Endpoint(
        "POST /projects/{id}/transfer",
        "project",
        "owner",
        lambda c, w: c.post(
            f"/api/v1/projects/{w.project.id}/transfer", json={"team_id": None}
        ),
    ),
    Endpoint(
        "GET /projects/{id}/summary",
        "project",
        "viewer",
        lambda c, w: c.get(f"/api/v1/projects/{w.project.id}/summary"),
    ),
    Endpoint(
        "DELETE /projects/{id}",
        "project",
        "owner",
        lambda c, w: c.delete(f"/api/v1/projects/{w.project.id}"),
    ),
    # Directories are "where MY copy of this project lives": a project-settings
    # write (any grant scope), but one any contributor may make for their own
    # machine, so the floor is editor. Unlinking someone else's row takes
    # admin (test_tasks.py).
    Endpoint(
        "PUT /projects/{id}/directories",
        "project",
        "editor",
        lambda c, w: c.put(
            f"/api/v1/projects/{w.project.id}/directories",
            json={"machine_id": str(w.subject_machine.id), "local_path": "/src"},
        ),
    ),
    Endpoint(
        "DELETE /projects/{id}/directories/{machine}",
        "project",
        "editor",
        lambda c, w: c.delete(
            f"/api/v1/projects/{w.project.id}/directories/{w.subject_machine.id}"
        ),
    ),
    Endpoint(
        "GET /projects/{id}/icon",
        "project",
        "viewer",
        lambda c, w: c.get(f"/api/v1/projects/{w.project.id}/icon"),
    ),
    Endpoint(
        "DELETE /projects/{id}/icon",
        "project",
        "admin",
        lambda c, w: c.delete(f"/api/v1/projects/{w.project.id}/icon"),
    ),
    # --- tasks ------------------------------------------------------------------
    Endpoint(
        "GET /task-labels?project_id",
        "tasks",
        "viewer",
        lambda c, w: c.get(f"/api/v1/task-labels?project_id={w.project.id}"),
    ),
    Endpoint(
        "GET /tasks",
        "tasks",
        "viewer",
        lambda c, w: c.get("/api/v1/tasks"),
        listed_ids=_ids(),
    ),
    # The cmd+K palette finds what the board shows. Text and identifier are
    # separate rows because each resolves the visible boards on its own.
    Endpoint(
        "GET /search?q={title}",
        "tasks",
        "viewer",
        lambda c, w: c.get("/api/v1/search", params={"q": w.task.title}),
        listed_ids=_search_task_ids,
    ),
    Endpoint(
        "GET /search?q={identifier}",
        "tasks",
        "viewer",
        lambda c, w: c.get("/api/v1/search", params={"q": "shb-1"}),
        listed_ids=_search_task_ids,
    ),
    Endpoint(
        "GET /tasks/{id}",
        "tasks",
        "viewer",
        lambda c, w: c.get(f"/api/v1/tasks/{w.task.id}"),
    ),
    Endpoint(
        "GET /tasks/{identifier}",
        "tasks",
        "viewer",
        lambda c, w: c.get("/api/v1/tasks/SHB-1"),
    ),
    Endpoint(
        "GET /tasks/{id}/timeline",
        "tasks",
        "viewer",
        lambda c, w: c.get(f"/api/v1/tasks/{w.task.id}/timeline"),
    ),
    Endpoint(
        "GET /tasks/{id}/sessions",
        "tasks",
        "viewer",
        lambda c, w: c.get(f"/api/v1/tasks/{w.task.id}/sessions"),
    ),
    # The task's whole record (created in, commented from, …), not only the
    # sessions filed under it: the same task floor.
    Endpoint(
        "GET /tasks/{id}/sessions?related=true",
        "tasks",
        "viewer",
        lambda c, w: c.get(
            f"/api/v1/tasks/{w.task.id}/sessions", params={"related": "true"}
        ),
    ),
    # The assign dialog's preview: the same floor as the assignment itself. A
    # profile that isn't the caller's answers with a `problem`, never a machine.
    Endpoint(
        "GET /tasks/{id}/run-target",
        "tasks",
        "editor",
        lambda c, w: c.get(
            f"/api/v1/tasks/{w.task.id}/run-target",
            params={"agent_profile_id": str(uuid4())},
        ),
    ),
    Endpoint(
        "POST /tasks {project_id}",
        "tasks",
        "editor",
        lambda c, w: c.post(
            "/api/v1/tasks", json={"title": "New", "project_id": str(w.project.id)}
        ),
    ),
    Endpoint(
        "PATCH /tasks/{id}",
        "tasks",
        "editor",
        lambda c, w: c.patch(f"/api/v1/tasks/{w.task.id}", json={"title": "Edited"}),
    ),
    Endpoint(
        "DELETE /tasks/{id}",
        "tasks",
        "editor",
        lambda c, w: c.delete(f"/api/v1/tasks/{w.task.id}"),
    ),
    Endpoint(
        "POST /tasks/{id}/comments",
        "tasks",
        "commenter",
        lambda c, w: c.post(f"/api/v1/tasks/{w.task.id}/comments", json={"body": "hi"}),
    ),
    Endpoint(
        "PUT /tasks/{id}/reactions",
        "tasks",
        "commenter",
        lambda c, w: c.put(
            f"/api/v1/tasks/{w.task.id}/reactions",
            json={"target_type": "task", "target_id": str(w.task.id), "emoji": "👍"},
        ),
    ),
    # --- sessions -----------------------------------------------------------
    Endpoint(
        "GET /agent-instances?scope=all",
        "sessions",
        "viewer",
        lambda c, w: c.get("/api/v1/agent-instances?scope=all"),
        listed_ids=_ids(),
    ),
    Endpoint(
        "GET /agent-instances/{id}",
        "sessions",
        "viewer",
        lambda c, w: c.get(f"/api/v1/agent-instances/{w.instance.id}"),
    ),
    Endpoint(
        "GET /agent-instances/{id}/messages",
        "sessions",
        "viewer",
        lambda c, w: c.get(f"/api/v1/agent-instances/{w.instance.id}/messages"),
    ),
    Endpoint(
        "POST /agent-instances/{id}/messages",
        "sessions",
        "editor",
        lambda c, w: c.post(
            f"/api/v1/agent-instances/{w.instance.id}/messages",
            json={"content": "go on"},
        ),
    ),
    Endpoint(
        "POST /agent-instances/{id}/messages/{mid}/cancel",
        "sessions",
        "editor",
        lambda c, w: c.post(
            f"/api/v1/agent-instances/{w.instance.id}/messages/{w.queued_message.id}/cancel"
        ),
    ),
    Endpoint(
        "POST /agent-instances/{id}/messages/{mid}/steer",
        "sessions",
        "editor",
        lambda c, w: c.post(
            f"/api/v1/agent-instances/{w.instance.id}/messages/{w.queued_message.id}/steer"
        ),
    ),
    # What a `#` in a sent message records: the floor is the send's own.
    # The task is the owner's, so a subject who passes records nothing, 200.
    Endpoint(
        "POST /agent-instances/{id}/references",
        "sessions",
        "editor",
        lambda c, w: c.post(
            f"/api/v1/agent-instances/{w.instance.id}/references",
            json={"task_ids": [str(w.task.id)]},
        ),
    ),
    Endpoint(
        "PATCH /agent-instances/{id} name",
        "sessions",
        "admin",
        lambda c, w: c.patch(
            f"/api/v1/agent-instances/{w.instance.id}", json={"name": "Renamed"}
        ),
    ),
    Endpoint(
        "PATCH /agent-instances/{id} pinned",
        "sessions",
        "admin",
        lambda c, w: c.patch(
            f"/api/v1/agent-instances/{w.instance.id}", json={"pinned": True}
        ),
    ),
    # Unfiling needs manage rights on the session alone; filing ONTO a
    # project additionally needs editor there (test_tasks.py covers that leg).
    Endpoint(
        "PATCH /agent-instances/{id} project_id",
        "sessions",
        "admin",
        lambda c, w: c.patch(
            f"/api/v1/agent-instances/{w.instance.id}", json={"project_id": None}
        ),
    ),
    Endpoint(
        "PUT /agent-instances/{id}/status",
        "sessions",
        "admin",
        lambda c, w: c.put(
            f"/api/v1/agent-instances/{w.instance.id}/status",
            json={"status": "COMPLETED"},
        ),
    ),
    Endpoint(
        "POST /agent-instances/{id}/stop-all",
        "sessions",
        "admin",
        lambda c, w: c.post(f"/api/v1/agent-instances/{w.instance.id}/stop-all"),
    ),
    Endpoint(
        "DELETE /agent-instances/{id}",
        "sessions",
        "admin",
        lambda c, w: c.delete(f"/api/v1/agent-instances/{w.instance.id}"),
    ),
    Endpoint(
        "GET /agent-instances/{id}/access",
        "sessions",
        "admin",
        lambda c, w: c.get(f"/api/v1/agent-instances/{w.instance.id}/access"),
    ),
    Endpoint(
        "POST /agent-instances/{id}/access",
        "sessions",
        "admin",
        lambda c, w: c.post(
            f"/api/v1/agent-instances/{w.instance.id}/access",
            json={"email": "third@example.com", "access": "READ"},
        ),
    ),
    Endpoint(
        "PATCH /agent-instances/{id}/access/{aid}",
        "sessions",
        "admin",
        lambda c, w: c.patch(
            f"/api/v1/agent-instances/{w.instance.id}/access/{w.share.id}",
            json={"access": "WRITE"},
        ),
    ),
    Endpoint(
        "DELETE /agent-instances/{id}/access/{aid}",
        "sessions",
        "admin",
        lambda c, w: c.delete(
            f"/api/v1/agent-instances/{w.instance.id}/access/{w.share.id}"
        ),
    ),
    # --- automations (§10.6) -------------------------------------------------
    # Readable through the project the automation's folder files it under, by
    # anyone whose standing covers its `automations` scope. Edit, delete and
    # run-now are the
    # author's alone: an automation runs an agent unattended on the author's
    # machine with the author's credentials, so no grant of any kind — not
    # even owning the project or the team — reaches them.
    Endpoint(
        "GET /automations?scope=all",
        "automations",
        "viewer",
        lambda c, w: c.get("/api/v1/automations?scope=all"),
        listed_ids=_ids(),
    ),
    Endpoint(
        "GET /automations?project_id={id}",
        "automations",
        "viewer",
        lambda c, w: c.get(f"/api/v1/automations?project_id={w.project.id}"),
        listed_ids=_ids(),
    ),
    # The caller's own drag order: their view only, so any standing that can
    # read the automation may rank it; an invisible id is dropped, not 404'd.
    Endpoint(
        "PUT /automations/order",
        "automations",
        "viewer",
        lambda c, w: c.put(
            "/api/v1/automations/order",
            json={"automation_ids": [str(w.automation.id)]},
        ),
        listed_ids=lambda r: {str(i) for i in r.json()["automation_ids"]},
    ),
    Endpoint(
        "GET /automations/{id}",
        "automations",
        "viewer",
        lambda c, w: c.get(f"/api/v1/automations/{w.automation.id}"),
    ),
    Endpoint(
        "GET /automations/{id}/runs",
        "automations",
        "viewer",
        lambda c, w: c.get(f"/api/v1/automations/{w.automation.id}/runs"),
    ),
    Endpoint(
        "PATCH /automations/{id}",
        "automations",
        "owner",
        lambda c, w: c.patch(
            f"/api/v1/automations/{w.automation.id}", json={"title": "renamed"}
        ),
    ),
    Endpoint(
        "DELETE /automations/{id}",
        "automations",
        "owner",
        lambda c, w: c.delete(f"/api/v1/automations/{w.automation.id}"),
    ),
    Endpoint(
        "POST /automations/{id}/run",
        "automations",
        "owner",
        lambda c, w: c.post(
            f"/api/v1/automations/{w.automation.id}/run", json={"status": "failed"}
        ),
    ),
    # --- owner-only, permanently (§4 / §10.6) --------------------------------
    # The default list is your own automations only — what the CLI and mobile
    # read. Machines and API keys are never reachable through a grant of any
    # kind.
    Endpoint(
        "GET /automations",
        "owner_only",
        "owner",
        lambda c, w: c.get("/api/v1/automations"),
        listed_ids=_ids(),
    ),
    Endpoint(
        "GET /machines/{id}",
        "owner_only",
        "owner",
        lambda c, w: c.get(f"/api/v1/machines/{w.owner_machine.id}"),
    ),
    # Anyone may send an order, but only their own machines are stored: the
    # owner's machine is dropped from everyone else's echo, and their order
    # never touches its rank.
    Endpoint(
        "PUT /machines/order",
        "owner_only",
        "owner",
        lambda c, w: c.put(
            "/api/v1/machines/order",
            json={"machine_ids": [str(w.owner_machine.id)]},
        ),
        listed_ids=lambda r: {str(i) for i in r.json()["machine_ids"]},
    ),
    Endpoint(
        "DELETE /auth/api-keys/{id}",
        "owner_only",
        "owner",
        lambda c, w: c.delete(f"/api/v1/auth/api-keys/{w.api_key.id}"),
    ),
    # --- people (grants) -----------------------------------------------------
    # Grant administration is admin on BOTH scopes (`area="grants"`): a
    # tasks-only admin sees the project but must not hand out, list or
    # revoke access to sessions it does not itself administer.
    Endpoint(
        "GET /projects/{id}/grants",
        "grants",
        "admin",
        lambda c, w: c.get(f"/api/v1/projects/{w.project.id}/grants"),
    ),
    Endpoint(
        "POST /projects/{id}/grants",
        "grants",
        "admin",
        lambda c, w: c.post(
            f"/api/v1/projects/{w.project.id}/grants",
            json={"email": "newcomer@example.com", "role": "viewer"},
        ),
    ),
    Endpoint(
        "PATCH /projects/{id}/grants/{gid}",
        "grants",
        "admin",
        lambda c, w: c.patch(
            f"/api/v1/projects/{w.project.id}/grants/{w.bystander_grant.id}",
            json={"role": "commenter"},
        ),
    ),
    Endpoint(
        "DELETE /projects/{id}/grants/{gid}",
        "grants",
        "admin",
        lambda c, w: c.delete(
            f"/api/v1/projects/{w.project.id}/grants/{w.bystander_grant.id}"
        ),
    ),
    # `#` composer references. Owner-only on purpose: "#" reaches your own
    # workspace, not a board you were granted. A collaborator who may read the task through /tasks/{id} still
    # gets nothing here — narrower than the grant, never wider.
    Endpoint(
        "GET /references",
        "owner_only",
        "owner",
        lambda c, w: c.get("/api/v1/references"),
        listed_ids=_ids(),
    ),
    Endpoint(
        "GET /references/task/{id}",
        "owner_only",
        "owner",
        lambda c, w: c.get(f"/api/v1/references/task/{w.task.id}"),
    ),
    Endpoint(
        "GET /references/session/{id}",
        "owner_only",
        "owner",
        lambda c, w: c.get(f"/api/v1/references/session/{w.instance.id}"),
    ),
    Endpoint(
        "GET /references/automation/{id}",
        "owner_only",
        "owner",
        lambda c, w: c.get(f"/api/v1/references/automation/{w.automation.id}"),
    ),
]

# What each list endpoint should (not) contain for the world's object.
_LISTED_OBJECT: dict[str, Callable[[World], str]] = {
    "GET /projects": lambda w: str(w.project.id),
    "PUT /projects/order": lambda w: str(w.project.id),
    "GET /tasks": lambda w: str(w.task.id),
    "GET /search?q={title}": lambda w: str(w.task.id),
    "GET /search?q={identifier}": lambda w: str(w.task.id),
    "GET /agent-instances?scope=all": lambda w: str(w.instance.id),
    "GET /automations": lambda w: str(w.automation.id),
    "GET /automations?project_id={id}": lambda w: str(w.automation.id),
    "GET /automations?scope=all": lambda w: str(w.automation.id),
    "PUT /automations/order": lambda w: str(w.automation.id),
    "PUT /machines/order": lambda w: str(w.owner_machine.id),
    "GET /references": lambda w: str(w.task.id),
}


def _standing_for(endpoint: Endpoint, standing: Standing) -> str | None:
    tasks, sessions, automations, project = standing
    if endpoint.area == "tasks":
        return tasks
    if endpoint.area == "sessions":
        return sessions
    if endpoint.area == "project":
        return project
    if endpoint.area == "grants":
        # Visible through the project; administered only with both scopes. A
        # scope the subject lacks counts as the bottom rung, so a one-scope
        # admin is forbidden rather than invisible.
        if project is None:
            return None
        if tasks is None or sessions is None:
            return "viewer"
        return tasks if RANK[tasks] <= RANK[sessions] else sessions
    if endpoint.area == "automations":
        # Through the project's `automations` scope only: a per-session share
        # opens a transcript, never the schedule behind it. Owning the project
        # or the team makes you an admin here, never the author — the literal
        # author is resolved by the caller.
        if automations is None:
            return None
        return "admin" if automations == "owner" else automations
    # owner_only: only the literal owner ever resolves — every grant-derived
    # standing, including team-project 'owner', is invisible here.
    return None


@pytest.mark.parametrize("world", list(SUBJECTS), indirect=True, ids=list(SUBJECTS))
@pytest.mark.parametrize("endpoint", ENDPOINTS, ids=[e.name for e in ENDPOINTS])
def test_authz_matrix(
    world: World, subject_client: TestClient, endpoint: Endpoint, request
):
    subject_kind = request.node.callspec.params["world"]
    standing = SUBJECTS[subject_kind]
    if endpoint.area == "owner_only":
        role = "owner" if subject_kind == "owner" else None
    elif endpoint.area == "automations" and subject_kind == "owner":
        role = "owner"
    else:
        role = _standing_for(endpoint, standing)
    expected = expected_outcome(role, endpoint.minimum)

    response = endpoint.call(subject_client, world)
    status = response.status_code
    detail = f"{subject_kind} on {endpoint.name}: {status} {response.text}"

    if endpoint.listed_ids is not None:
        assert status == 200, detail
        target = _LISTED_OBJECT[endpoint.name](world)
        present = target in endpoint.listed_ids(response)
        # A list never 403s; a role below the floor still sees the row.
        assert present == (expected != "invisible"), detail
        return

    if expected == "invisible":
        assert status == 404, detail
    elif expected == "forbidden":
        assert status == 403, detail
    else:
        assert 200 <= status < 300, detail


def test_every_dashboard_route_is_in_the_matrix_or_owner_only():
    """A new route on the tasks/agents routers must be classified here. This is
    the guard against "added an endpoint, forgot the lens"."""
    # (method, path): a new verb on an already-covered path needs its own row
    # too — PATCH on a share is not the same decision as DELETE on it.
    covered = {
        (e.name.split(" ")[0], e.name.split(" ")[1].split("?")[0]) for e in ENDPOINTS
    }
    # Paths on the dashboard routers that carry a project/task/session id and
    # therefore need a standing decision. Anything new lands here → fails.
    from backend.api import agents, automations, project_grants, tasks

    def paths(router):
        for route in router.routes:
            path = getattr(route, "path", "")
            methods = getattr(route, "methods", set())
            for method in methods:
                yield method, path

    expected_uncovered = {
        # Icon upload needs a multipart body + S3; it shares its guard
        # (`get_accessible_project(minimum="admin")`) with DELETE /icon.
        ("PUT", "/projects/{project_id}/icon"),
        # Create is personal (no target object); labels are checked on their
        # own row's visibility in test_access.py.
        ("POST", "/projects"),
        ("POST", "/task-labels"),
        ("PATCH", "/task-labels/{label_id}"),
        ("DELETE", "/task-labels/{label_id}"),
        # Comment edit/delete are author-only on top of `commenter` on the task
        # (test_task_timeline.py); the task floor is what this matrix checks.
        ("PATCH", "/tasks/{task_id}/comments/{comment_id}"),
        ("DELETE", "/tasks/{task_id}/comments/{comment_id}"),
        # Per-user catalogues, not per-object.
        ("GET", "/agent-types"),
        ("GET", "/agent-types/{type_id}/instances"),
        ("GET", "/agent-catalog"),
        ("GET", "/agent-summary"),
        ("GET", "/agent-instances/stream"),
        # The caller's own sessions only, whatever `project_id` it is given
        # (test_session_history.py).
        ("GET", "/agent-instances/history"),
        ("GET", "/agent-instances/{instance_id}/messages/stream"),
        # Leaving is the caller dropping their own grant: 204 for a direct
        # grantee, 409 for an owner or a team-derived standing. Not a
        # role floor, so it is exercised in test_project_people.py.
        ("POST", "/projects/{project_id}/leave"),
        # Creating an automation targets the caller's own machine; there is
        # no existing object to hold a standing on.
        ("POST", "/automations"),
    }
    normalise = {
        "/projects/{project_id}": "/projects/{id}",
        "/projects/{project_id}/directories": "/projects/{id}/directories",
        "/projects/{project_id}/directories/{machine_id}": "/projects/{id}/directories/{machine}",
        "/projects/{project_id}/icon": "/projects/{id}/icon",
        "/projects/{project_id}/summary": "/projects/{id}/summary",
        "/projects/{project_id}/follow": "/projects/{id}/follow",
        "/projects/{project_id}/transfer": "/projects/{id}/transfer",
        "/tasks/{task_id}": "/tasks/{id}",
        "/tasks/{task_id}/sessions": "/tasks/{id}/sessions",
        "/tasks/{task_id}/run-target": "/tasks/{id}/run-target",
        "/tasks/{task_id}/timeline": "/tasks/{id}/timeline",
        "/tasks/{task_id}/comments": "/tasks/{id}/comments",
        "/tasks/{task_id}/reactions": "/tasks/{id}/reactions",
        "/agent-instances/{instance_id}": "/agent-instances/{id}",
        "/agent-instances/{instance_id}/messages": "/agent-instances/{id}/messages",
        "/agent-instances/{instance_id}/messages/{message_id}/cancel": "/agent-instances/{id}/messages/{mid}/cancel",
        "/agent-instances/{instance_id}/messages/{message_id}/steer": "/agent-instances/{id}/messages/{mid}/steer",
        "/agent-instances/{instance_id}/status": "/agent-instances/{id}/status",
        "/agent-instances/{instance_id}/stop-all": "/agent-instances/{id}/stop-all",
        "/agent-instances/{instance_id}/access": "/agent-instances/{id}/access",
        "/agent-instances/{instance_id}/access/{access_id}": "/agent-instances/{id}/access/{aid}",
        "/projects/{project_id}/grants": "/projects/{id}/grants",
        "/projects/{project_id}/grants/{grant_id}": "/projects/{id}/grants/{gid}",
        "/automations/{automation_id}": "/automations/{id}",
        "/automations/{automation_id}/runs": "/automations/{id}/runs",
        "/automations/{automation_id}/run": "/automations/{id}/run",
    }
    missing = []
    for router in (
        tasks.router,
        agents.router,
        project_grants.router,
        automations.router,
    ):
        for method, path in paths(router):
            if (method, path) in expected_uncovered:
                continue
            if (method, normalise.get(path, path)) not in covered:
                missing.append((method, path))
    assert not missing, f"routes without a matrix row: {missing}"


class TestProjectResponseReportsTheCallersRealStanding:
    """`role` / `scopes` are facts about the caller, not columns on the row, so
    `ProjectResponse.model_validate(project)` cannot supply them. Six of the
    seven project endpoints used to skip the resolution and fall through to the
    field defaults — which defaulted to `owner` + both scopes, i.e. an
    authorization field defaulting to the *highest* privilege. A grantee was
    told it owned the board and rendered affordances that 403 on use.
    """

    @pytest.mark.parametrize("world", ["admin"], indirect=True)
    def test_patch_project_reports_admin_not_owner(self, subject_client, world):
        response = subject_client.patch(
            f"/api/v1/projects/{world.project.id}", json={"name": "Renamed"}
        )
        assert response.status_code == 200
        body = response.json()
        assert body["role"] == "admin"
        assert sorted(body["scopes"]) == sorted(GRANT_SCOPES)

    @pytest.mark.parametrize("world", ["admin"], indirect=True)
    def test_list_and_detail_agree(self, subject_client, world):
        listed = subject_client.get("/api/v1/projects")
        assert listed.status_code == 200
        from_list = next(p for p in listed.json() if p["id"] == str(world.project.id))
        patched = subject_client.patch(
            f"/api/v1/projects/{world.project.id}", json={"name": "Renamed"}
        ).json()
        assert from_list["role"] == patched["role"]
        assert sorted(from_list["scopes"]) == sorted(patched["scopes"])

    def test_bare_validate_defaults_to_least_privilege(self):
        """The safety net: if a future call site forgets, it must under-report
        (a hidden button) rather than claim ownership (a phantom one)."""
        from backend.models import ProjectResponse

        fields = ProjectResponse.model_fields
        assert fields["role"].default == "viewer"
        assert fields["scopes"].default_factory() == []  # type: ignore[misc]

    @pytest.mark.parametrize("world", ["owner"], indirect=True)
    def test_owner_still_reports_owner(self, subject_client, world):
        body = subject_client.patch(
            f"/api/v1/projects/{world.project.id}", json={"name": "Renamed"}
        ).json()
        assert body["role"] == "owner"
        assert sorted(body["scopes"]) == sorted(GRANT_SCOPES)
