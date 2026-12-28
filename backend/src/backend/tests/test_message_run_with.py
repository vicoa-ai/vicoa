from uuid import uuid4

import pytest

from shared.database.enums import AgentStatus, InstanceAccessLevel
from shared.database.models import User, UserInstanceAccess


def _send(client, instance_id, **body):
    return client.post(
        f"/api/v1/agent-instances/{instance_id}/messages",
        json={"content": "carry on", **body},
    )


def test_run_with_is_kept_beside_the_queue_stamp(
    authenticated_client, test_agent_instance
):
    assert test_agent_instance.status == AgentStatus.ACTIVE
    run_with = {"model": "opus", "replaces": {"model": "fable"}}

    response = _send(authenticated_client, test_agent_instance.id, run_with=run_with)

    assert response.status_code == 200
    assert response.json()["message_metadata"] == {
        "queue": {"status": "queued"},
        "run_with": run_with,
    }


def test_a_message_without_run_with_has_no_trace_of_it(
    authenticated_client, test_db, test_agent_instance
):
    test_agent_instance.status = AgentStatus.AWAITING_INPUT
    test_db.commit()

    body = _send(authenticated_client, test_agent_instance.id).json()

    assert "run_with" not in (body["message_metadata"] or {})


@pytest.mark.parametrize("run_with", [{"model": "x" * 201}, {"effort": "x" * 51}])
def test_an_overlong_value_is_refused(
    authenticated_client, test_agent_instance, run_with
):
    response = _send(authenticated_client, test_agent_instance.id, run_with=run_with)

    assert response.status_code == 422


def test_someone_it_is_shared_with_cannot_change_the_agent(
    authenticated_client, test_db, test_agent_instance
):
    owner = User(id=uuid4(), email="owner@example.com", display_name="Owner")
    test_db.add(owner)
    test_db.flush()
    guest_id = test_agent_instance.user_id
    test_agent_instance.user_id = owner.id
    test_db.add(
        UserInstanceAccess(
            agent_instance_id=test_agent_instance.id,
            shared_email="guest@example.com",
            user_id=guest_id,
            access=InstanceAccessLevel.WRITE,
            granted_by_user_id=owner.id,
        )
    )
    test_db.commit()

    def send(run_with):
        instance_id = test_agent_instance.id
        return _send(authenticated_client, instance_id, run_with=run_with).status_code

    assert send({"agent": "codex"}) == 403
    assert send({"model": "opus"}) == 200
