"""A 402 on `/machines/register` is a plan answer, not a crash.

Registration hard-failing is not a cosmetic problem: `run()` calls
`register_machine()` first, and on the desktop a raised `HTTPError` there takes
the whole setup flow down with a traceback. A plan-capacity refusal has to wind
the daemon down with a message the user can act on, and — unlike a 401 — must
leave the credential alone, because signing in again fixes nothing.

Unit tests: no DB, no real network, and never the real ~/.vicoa state file.
"""

from __future__ import annotations

import sys

import pytest
import requests

from vicoa import machine_daemon as md
from vicoa.agent_install import AgentInstaller
from vicoa.machine_daemon import MachineDaemon
from vicoa.machine_state import write_daemon_entry
from vicoa.sdk.exceptions import MachineLimitReached


@pytest.fixture(autouse=True)
def _no_agent_housekeeping(monkeypatch: pytest.MonkeyPatch) -> None:
    """run() tidies ~/.vicoa/agents and starts upgrades: never the real ones here."""
    monkeypatch.setattr(AgentInstaller, "tidy", lambda self: None)
    monkeypatch.setattr(MachineDaemon, "_upgrade_managed_agents", lambda self: None)


@pytest.fixture
def daemon(monkeypatch) -> MachineDaemon:
    d = MachineDaemon(api_key="test-key", base_url="http://localhost:0")
    # Never touch the real ~/.vicoa state file.
    monkeypatch.setattr(d, "_persist_entry", lambda updates: None)
    return d


class _FakeResp:
    """Mimics the slice of ``requests.Response`` the daemon touches."""

    def __init__(self, status_code: int, json_body: dict | None = None) -> None:
        self.status_code = status_code
        self._json = json_body
        self.text = ""

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}")

    def json(self) -> dict:
        if self._json is None:
            raise ValueError("not json")
        return self._json


def test_402_for_machines_raises_a_typed_error(daemon: MachineDaemon) -> None:
    response = _FakeResp(
        402,
        {"detail": "Your plan includes 1 machines.", "capability": "limit.machines"},
    )
    with pytest.raises(MachineLimitReached) as exc:
        daemon._raise_for_machine_limit(response)
    assert exc.value.detail == "Your plan includes 1 machines."
    assert daemon.machine_limit_reached is True


def test_the_detail_survives_for_the_user_to_read(daemon: MachineDaemon) -> None:
    """The server's sentence is the only upgrade copy the daemon has; a generic
    fallback here would hide which limit was hit."""
    with pytest.raises(MachineLimitReached) as exc:
        daemon._raise_for_machine_limit(
            _FakeResp(402, {"detail": "Custom reason", "capability": "limit.machines"})
        )
    assert "Custom reason" in str(exc.value)


def test_a_402_for_another_capability_is_left_alone(daemon: MachineDaemon) -> None:
    """Only the machines capability is about this host's right to exist. Any
    other 402 falls through to raise_for_status rather than silently killing
    the daemon."""
    daemon._raise_for_machine_limit(
        _FakeResp(402, {"detail": "seats", "capability": "collab.team_seat"})
    )
    assert daemon.machine_limit_reached is False


def test_a_402_with_an_unreadable_body_still_stops_registration(
    daemon: MachineDaemon,
) -> None:
    """A proxy-generated 402 has no JSON. Treat it as the machine limit — it is
    the only 402 this endpoint can produce — with generic copy."""
    with pytest.raises(MachineLimitReached):
        daemon._raise_for_machine_limit(_FakeResp(402, None))


@pytest.mark.parametrize("status", [200, 401, 403, 500])
def test_other_statuses_pass_through(daemon: MachineDaemon, status: int) -> None:
    daemon._raise_for_machine_limit(_FakeResp(status, {}))
    assert daemon.machine_limit_reached is False


def test_register_machine_surfaces_the_limit_instead_of_http_error(
    daemon: MachineDaemon, monkeypatch
) -> None:
    """End to end through `register_machine`: the caller sees
    MachineLimitReached, never requests.HTTPError."""
    monkeypatch.setattr(
        "vicoa.machine_daemon.migrate_legacy_flat_state", lambda base_url: None
    )
    monkeypatch.setattr(daemon, "_load_entry", lambda: {"machine_id": "m-1"})
    monkeypatch.setattr(
        daemon.session,
        "post",
        lambda *a, **k: _FakeResp(
            402, {"detail": "no room", "capability": "limit.machines"}
        ),
    )
    with pytest.raises(MachineLimitReached):
        daemon.register_machine()


def test_the_credential_is_not_faulted(daemon: MachineDaemon) -> None:
    """The key is fine — only the plan is full. Stamping fatal-auth would send
    the user through a pointless re-login that cannot fix it."""
    with pytest.raises(MachineLimitReached):
        daemon._raise_for_machine_limit(
            _FakeResp(402, {"capability": "limit.machines"})
        )
    assert daemon.fatal_auth is False


def test_handle_machine_limit_reports_status_without_auth_stamp(
    daemon: MachineDaemon, monkeypatch
) -> None:
    persisted: list[dict] = []
    statuses: list[str] = []
    monkeypatch.setattr(daemon, "_persist_entry", persisted.append)
    daemon.on_cloud_status = statuses.append

    daemon._handle_machine_limit()

    assert statuses == ["machine_limit"]
    assert len(persisted) == 1
    assert persisted[0]["daemon_pid"] is None
    assert persisted[0]["machine_limit_at"]
    # The credential is fine — only the plan is full.
    assert "auth_invalid_at" not in persisted[0]


def test_the_servers_sentence_is_stamped_for_other_surfaces(
    daemon: MachineDaemon, monkeypatch
) -> None:
    """The CLI and the desktop both explain this from the state file, not from
    the daemon's stdout — a spawned daemon's output goes to DEVNULL and
    nobody watches the desktop's child process."""
    persisted: list[dict] = []
    monkeypatch.setattr(daemon, "_persist_entry", persisted.append)

    with pytest.raises(MachineLimitReached):
        daemon._raise_for_machine_limit(
            _FakeResp(
                402,
                {
                    "detail": "Your plan includes 1 machine.",
                    "capability": "limit.machines",
                },
            )
        )
    daemon._handle_machine_limit()

    assert daemon.machine_limit_detail == "Your plan includes 1 machine."
    assert persisted[0]["machine_limit_detail"] == "Your plan includes 1 machine."


def test_a_successful_register_clears_the_stamp(
    daemon: MachineDaemon, monkeypatch
) -> None:
    """Freeing a machine elsewhere, or upgrading, heals it on the next launch
    without the user having to find and clear anything by hand."""
    monkeypatch.setattr(
        "vicoa.machine_daemon.migrate_legacy_flat_state", lambda base_url: None
    )
    monkeypatch.setattr(daemon, "_load_entry", lambda: {"machine_id": "m-1"})
    persisted: list[dict] = []
    monkeypatch.setattr(daemon, "_persist_entry", persisted.append)
    monkeypatch.setattr(
        daemon.session,
        "post",
        lambda *a, **k: _FakeResp(
            200,
            {
                "machine_id": "m-1",
                "display_name": None,
                "hostname": "h",
                "platform": "p",
            },
        ),
    )

    daemon.register_machine()

    stamped = [e for e in persisted if "machine_limit_at" in e]
    assert stamped and stamped[-1]["machine_limit_at"] is None
    assert stamped[-1]["machine_limit_detail"] is None


BASE_URL = "https://api.example.com"
EARLIER = "2026-11-01T00:00:00+00:00"
AGAIN = "2026-12-27T00:00:00+00:00"


class TestStartingAfterARefusal:
    @pytest.fixture
    def start(self, tmp_path, monkeypatch):
        """Starts a stand-in daemon that writes ``answer`` to the state file."""
        monkeypatch.setattr(md, "migrate_legacy_flat_state", lambda *a, **k: None)
        monkeypatch.setattr(md, "_reset_state_on_identity_change", lambda *a, **k: None)
        monkeypatch.setattr(md, "MACHINE_LIMIT_ANSWER_TIMEOUT_SECONDS", 10.0)
        state = tmp_path / "daemon_state.json"

        def run(entry: dict, answer: dict | None) -> md.DaemonStartResult:
            write_daemon_entry(BASE_URL, entry, state)
            script = (
                ""
                if answer is None
                else (
                    "import time; from pathlib import Path;"
                    "from vicoa.machine_state import update_daemon_entry;"
                    "time.sleep(0.2);"
                    f"update_daemon_entry({BASE_URL!r}, {answer!r}, Path({str(state)!r}))"
                )
            )
            monkeypatch.setattr(
                md, "build_daemon_command", lambda **k: [sys.executable, "-c", script]
            )
            return md.ensure_background_daemon_running(
                api_key="k", base_url=BASE_URL, state_path=state
            )

        return run

    def test_connects_once_the_plan_has_room(self, start) -> None:
        answer = {"machine_id": "m1", "machine_limit_at": None}
        result = start({"machine_limit_at": EARLIER}, answer)
        assert result is md.DaemonStartResult.SPAWNED

    def test_says_so_when_the_plan_is_still_full(self, start) -> None:
        answer = {"daemon_pid": None, "machine_limit_at": AGAIN}
        result = start({"machine_limit_at": EARLIER}, answer)
        assert result is md.DaemonStartResult.MACHINE_LIMIT

    def test_a_daemon_that_dies_without_an_answer_is_not_a_refusal(self, start) -> None:
        result = start({"machine_limit_at": EARLIER}, None)
        assert result is md.DaemonStartResult.SPAWNED

    def test_does_not_hold_up_the_session_for_a_slow_answer(
        self, start, monkeypatch
    ) -> None:
        monkeypatch.setattr(md, "MACHINE_LIMIT_ANSWER_TIMEOUT_SECONDS", 0.0)
        result = start({"machine_limit_at": EARLIER}, {"machine_limit_at": AGAIN})
        assert result is md.DaemonStartResult.SPAWNED

    def test_a_first_start_does_not_wait(self, start, monkeypatch) -> None:
        def never(*args: object) -> bool:
            raise AssertionError("waited for an answer")

        monkeypatch.setattr(md, "_refused_again", never)
        assert start({}, None) is md.DaemonStartResult.SPAWNED


class TestTheMessage:
    """Both CLI paths print the same thing: a foreground `vicoa daemon` and the
    daemon that `vicoa <agent>` spawns. A user who hits this twice should not
    get two different explanations — which is what happened before, when the
    foreground path printed the server's sentence alone with nowhere to go."""

    def test_it_names_where_to_upgrade(self) -> None:
        from vicoa.machine_daemon import machine_limit_message

        message = machine_limit_message(
            "Your plan includes 1 machine, and one is already connected.",
            "https://example.test/pricing",
        )
        assert "Your plan includes 1 machine" in message
        assert "Upgrade: https://example.test/pricing" in message
        assert "Settings > Machines" in message

    def test_no_url_means_no_upgrade_line(self) -> None:
        """A self-host meters nothing and sells nothing; a guessed link would
        be worse than none."""
        from vicoa.machine_daemon import machine_limit_message

        message = machine_limit_message("No room for another machine.")
        assert "Upgrade:" not in message
        assert "Settings > Machines" in message

    def test_the_foreground_daemon_prints_it(self, daemon, monkeypatch, capsys) -> None:
        from vicoa.machine_daemon import MachineLimitReached

        monkeypatch.setattr(daemon, "_sweep_worktree_trash", lambda: None)
        monkeypatch.setattr(daemon, "_handle_machine_limit", lambda: None)

        def refuse() -> None:
            raise MachineLimitReached("No room.", "https://example.test/pricing")

        monkeypatch.setattr(daemon, "register_machine", refuse)
        daemon.run()

        out = capsys.readouterr().out
        assert "Upgrade: https://example.test/pricing" in out
        assert daemon.machine_limit_reached is True
