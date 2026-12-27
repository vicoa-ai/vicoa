"""`GET /agent-instances?started_below=`: what a session started, all the way down."""

from uuid import uuid4


from shared.database.enums import AgentStatus
from shared.database.models import AgentInstance, User


def _below(client, session: AgentInstance) -> dict[str, str]:
    response = client.get(f"/api/v1/agent-instances?started_below={session.id}")
    assert response.status_code == 200, response.text
    return {item["id"]: item["status"] for item in response.json()["items"]}


def test_lists_the_chain_past_an_archived_session(authenticated_client, add_session):
    starter = add_session()
    archived = add_session(starter, status=AgentStatus.COMPLETED)
    grandchild = add_session(archived)
    add_session(starter, status=AgentStatus.DELETED)
    beside = add_session()

    assert _below(authenticated_client, starter) == {
        str(archived.id): "COMPLETED",
        str(grandchild.id): "ACTIVE",
    }
    assert _below(authenticated_client, beside) == {}


def test_nothing_of_someone_elses_session(authenticated_client, test_db, add_session):
    stranger = User(id=uuid4(), email="stranger@example.com")
    test_db.add(stranger)
    test_db.commit()
    starter = add_session(user_id=stranger.id)
    add_session(starter, user_id=stranger.id)

    assert _below(authenticated_client, starter) == {}
