from __future__ import annotations

from datetime import datetime, timezone

import pytest

from backend.tests.test_shared_automations import _automation, _machine, _session
from shared.database import Automation

_NEXT_RUN = datetime(2999, 1, 1, 9, tzinfo=timezone.utc)


def _remove(client, machine) -> None:
    response = client.delete(f"/api/v1/machines/{machine.id}")
    assert response.status_code == 204, response.text


def _patch(client, automation_id, **fields):
    return client.patch(f"/api/v1/automations/{automation_id}", json=fields)


@pytest.fixture
def machine(test_db, test_user):
    return _machine(test_db, test_user)


@pytest.fixture
def automation_without_machine(
    authenticated_client, test_db, test_user, machine
) -> Automation:
    row = _automation(test_db, test_user, machine, "/repo", next_run_at=_NEXT_RUN)
    test_db.commit()
    _remove(authenticated_client, machine)
    test_db.expire_all()
    return row


def test_only_its_own_automations_are_paused(
    authenticated_client, test_db, test_user, machine
):
    gone = _automation(test_db, test_user, machine, "/repo", next_run_at=_NEXT_RUN)
    kept = _automation(test_db, test_user, _machine(test_db, test_user), "/repo")
    test_db.commit()

    _remove(authenticated_client, machine)

    listed = {
        row["id"]: row for row in authenticated_client.get("/api/v1/automations").json()
    }
    after = listed[str(gone.id)]
    assert (after["enabled"], after["machine_id"]) == (False, None)
    assert after["directory"] == "/repo"
    assert after["next_run_at"].startswith("2999-01-01T09:00:00")
    assert listed[str(kept.id)]["enabled"] is True


def test_it_resumes_only_once_it_has_a_machine(
    authenticated_client, test_db, test_user, automation_without_machine
):
    refused = _patch(authenticated_client, automation_without_machine.id, enabled=True)
    assert refused.status_code == 400
    assert "no machine" in refused.json()["detail"]
    test_db.expire_all()
    assert automation_without_machine.enabled is False

    other = _machine(test_db, test_user)
    test_db.commit()
    moved = _patch(
        authenticated_client,
        automation_without_machine.id,
        machine_id=str(other.id),
        directory="/new",
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["enabled"] is False
    resumed = _patch(authenticated_client, automation_without_machine.id, enabled=True)
    assert resumed.status_code == 200, resumed.text
    assert resumed.json()["enabled"] is True


def test_it_can_be_edited_without_a_machine(
    authenticated_client, automation_without_machine
):
    renamed = _patch(
        authenticated_client, automation_without_machine.id, title="Renamed"
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["enabled"] is False


def test_one_that_runs_in_a_session_follows_the_sessions_machine(
    authenticated_client, test_db, test_user, machine
):
    session = _session(test_db, test_user, None)
    session.machine_id = machine.id
    session.project = "/repo"
    row = _automation(
        test_db, test_user, machine, "/repo", agent_instance_id=session.id
    )
    test_db.commit()
    _remove(authenticated_client, machine)
    assert _patch(authenticated_client, row.id, enabled=True).status_code == 400

    other = _machine(test_db, test_user)
    test_db.expire_all()
    session.machine_id = other.id
    test_db.commit()
    resumed = _patch(authenticated_client, row.id, enabled=True)
    assert resumed.status_code == 200, resumed.text
    assert resumed.json()["machine_id"] == str(other.id)
