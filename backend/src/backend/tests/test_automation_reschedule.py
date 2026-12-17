"""The dashboard's route; the agent-facing route and the sweep are in
`servers/tests/test_automation_endpoints.py`."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from backend.tests.test_shared_automations import _automation, _machine
from shared.database import Automation

_FUTURE = "2999-01-01T09:00:00Z"
_RAN_AT = datetime.now(timezone.utc) - timedelta(minutes=5)


@pytest.fixture
def fired(test_db, test_user) -> Automation:
    row = _automation(
        test_db,
        test_user,
        _machine(test_db, test_user),
        "/repo",
        schedule_kind="once",
        frequency=None,
        enabled=False,
        next_run_at=None,
        last_run_at=_RAN_AT,
        last_run_status="fired",
    )
    test_db.commit()
    return row


def _patch(client, automation: Automation, **fields) -> dict:
    response = client.patch(f"/api/v1/automations/{automation.id}", json=fields)
    assert response.status_code == 200, response.text
    return response.json()


def test_a_new_time_switches_it_on(authenticated_client, fired):
    updated = _patch(authenticated_client, fired, schedule_kind="once", run_at=_FUTURE)
    assert updated["enabled"] is True
    assert updated["next_run_at"].startswith("2999-01-01T09:00:00")


def test_enabled_false_is_kept(authenticated_client, fired):
    updated = _patch(authenticated_client, fired, run_at=_FUTURE, enabled=False)
    assert updated["enabled"] is False
    assert updated["next_run_at"].startswith("2999-01-01T09:00:00")


def test_turning_it_into_a_recurring_one_switches_it_on(authenticated_client, fired):
    updated = _patch(
        authenticated_client,
        fired,
        schedule_kind="recurring",
        frequency={"kind": "daily", "time": "09:00"},
    )
    assert updated["enabled"] is True
    assert updated["next_run_at"] is not None


def test_a_title_edit_changes_nothing_else(authenticated_client, fired):
    before = authenticated_client.get(f"/api/v1/automations/{fired.id}").json()
    updated = _patch(authenticated_client, fired, title="Renamed")
    changed = {key for key in before if before[key] != updated[key]}
    assert changed - {"updated_at"} == {"title"}


def test_the_old_time_sent_back_leaves_it_off(authenticated_client, fired):
    updated = _patch(
        authenticated_client,
        fired,
        prompt="New",
        schedule_kind="once",
        run_at=_RAN_AT.isoformat(),
    )
    assert (updated["enabled"], updated["next_run_at"]) == (False, None)
