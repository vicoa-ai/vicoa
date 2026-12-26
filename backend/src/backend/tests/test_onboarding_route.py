"""`GET /onboarding`: the dashboard checklist's steps, from existence checks."""

from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from shared.database import (
    AgentInstance,
    AgentType,
    Automation,
    Machine,
    Message,
    Project,
    Task,
    User,
)
from shared.database.enums import AgentStatus, SenderType

NOTHING_DONE = {
    "machine_connected": False,
    "agent_connected": False,
    "message_sent": False,
    "task_created": False,
    "automation_created": False,
}


def _session(db: Session, owner: User) -> AgentInstance:
    agent_type = AgentType(user_id=owner.id, name=f"claude code {uuid4()}")
    db.add(agent_type)
    db.flush()
    instance = AgentInstance(
        agent_type_id=agent_type.id, user_id=owner.id, status=AgentStatus.ACTIVE
    )
    db.add(instance)
    db.flush()
    return instance


def _message(db: Session, instance: AgentInstance, sender: SenderType) -> None:
    db.add(
        Message(
            agent_instance_id=instance.id,
            sender_type=sender,
            sender_user_id=instance.user_id if sender == SenderType.USER else None,
            content="x",
        )
    )
    db.flush()


def _machine(
    db: Session, owner: User, agents: dict[str, bool] | None = None
) -> Machine:
    machine = Machine(
        user_id=owner.id,
        display_name="box",
        hostname="box.local",
        home_dir="/home/u",
        machine_metadata=None if agents is None else {"available_agents": agents},
    )
    db.add(machine)
    db.flush()
    return machine


def _automation(db: Session, owner: User) -> None:
    machine = _machine(db, owner)
    db.add(
        Automation(
            user_id=owner.id,
            machine_id=machine.id,
            directory="/home/u/repo",
            title="Nightly sweep",
            prompt="sweep the queue",
            session_config={"agent": "claude"},
            schedule_kind="recurring",
            frequency={"kind": "daily", "time": "09:00"},
            timezone="UTC",
        )
    )
    db.flush()


def _other_user(db: Session) -> User:
    user = User(id=uuid4(), email=f"{uuid4()}@example.com", display_name="Someone else")
    db.add(user)
    db.flush()
    return user


def test_a_new_account_has_done_nothing(authenticated_client: TestClient) -> None:
    response = authenticated_client.get("/api/v1/onboarding")

    assert response.status_code == 200
    assert response.json() == NOTHING_DONE


def test_a_registered_machine_counts_before_any_session(
    authenticated_client: TestClient, test_db: Session, test_user: User
) -> None:
    _machine(test_db, test_user)

    body = authenticated_client.get("/api/v1/onboarding").json()

    assert body["machine_connected"] is True
    assert body["agent_connected"] is False


def test_an_installed_agent_counts_before_any_session(
    authenticated_client: TestClient, test_db: Session, test_user: User
) -> None:
    _machine(test_db, test_user, {"claude": False, "codex": False})
    assert (
        authenticated_client.get("/api/v1/onboarding").json()["agent_connected"]
        is False
    )

    _machine(test_db, test_user, {"claude": False, "codex": True})
    body = authenticated_client.get("/api/v1/onboarding").json()

    assert body["agent_connected"] is True
    assert body["message_sent"] is False


def test_agent_messages_alone_are_not_a_sent_message(
    authenticated_client: TestClient, test_db: Session, test_user: User
) -> None:
    _message(test_db, _session(test_db, test_user), SenderType.AGENT)

    body = authenticated_client.get("/api/v1/onboarding").json()

    assert body["agent_connected"] is True
    assert body["message_sent"] is False


def test_a_user_message_in_any_session_counts(
    authenticated_client: TestClient, test_db: Session, test_user: User
) -> None:
    _message(test_db, _session(test_db, test_user), SenderType.AGENT)
    later = _session(test_db, test_user)
    _message(test_db, later, SenderType.AGENT)
    _message(test_db, later, SenderType.USER)

    body = authenticated_client.get("/api/v1/onboarding").json()

    assert body["message_sent"] is True


def test_prompts_an_import_brought_in_were_not_sent_from_vicoa(
    authenticated_client: TestClient, test_db: Session, test_user: User
) -> None:
    imported = _session(test_db, test_user)
    imported.instance_metadata = {"imported_from": {"agent": "claude"}}
    _message(test_db, imported, SenderType.USER)
    test_db.query(Message).update({Message.sender_user_id: None})
    assert (
        authenticated_client.get("/api/v1/onboarding").json()["message_sent"] is False
    )

    _message(test_db, imported, SenderType.USER)
    body = authenticated_client.get("/api/v1/onboarding").json()
    assert body["message_sent"] is True


def test_tasks_and_automations_count(
    authenticated_client: TestClient, test_db: Session, test_user: User
) -> None:
    project = Project(user_id=test_user.id, name="Board")
    test_db.add(project)
    test_db.flush()
    test_db.add(Task(user_id=test_user.id, project_id=project.id, title="Ship it"))
    _automation(test_db, test_user)

    body = authenticated_client.get("/api/v1/onboarding").json()

    assert body["task_created"] is True
    assert body["automation_created"] is True


def test_an_unfiled_task_counts(
    authenticated_client: TestClient, test_db: Session, test_user: User
) -> None:
    test_db.add(Task(user_id=test_user.id, project_id=None, title="Loose end"))
    test_db.flush()

    assert authenticated_client.get("/api/v1/onboarding").json()["task_created"] is True


def test_someone_elses_progress_is_not_yours(
    authenticated_client: TestClient, test_db: Session
) -> None:
    other = _other_user(test_db)
    session = _session(test_db, other)
    _message(test_db, session, SenderType.USER)
    _machine(test_db, other, {"claude": True})
    project = Project(user_id=other.id, name="Their board")
    test_db.add(project)
    test_db.flush()
    test_db.add(Task(user_id=other.id, project_id=project.id, title="Theirs"))
    _automation(test_db, other)

    assert authenticated_client.get("/api/v1/onboarding").json() == NOTHING_DONE
