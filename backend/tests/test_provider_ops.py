"""Settings → Providers / `vicoa provider`: add, remove, list and — the part
track A could not do — *probe* a provider by running the real handshake
against a fake ACP agent.

The fake agent is a tiny NDJSON JSON-RPC server written to tmp_path; its
behaviour is picked with FAKE_ACP_MODE so one script covers the happy path,
auth-required, and "not actually an ACP server". No external CLI is needed,
so this runs everywhere the unit suite does.
"""

from __future__ import annotations

import json
import os
import stat
import sys
import textwrap
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from integrations.headless import generic_acp
from integrations.headless.acp_client import ACPError
from vicoa.rpc import provider_ops

FAKE_AGENT = textwrap.dedent(
    """
    import json, os, sys
    mode = os.environ.get("FAKE_ACP_MODE", "ok")
    if mode == "garbage":
        sys.stderr.write("error: unknown command 'acp'\\n")
        sys.stderr.flush()
        sys.exit(2)
    authed = mode not in ("auth", "signed-out")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        mid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
        if method == "initialize":
            if mode == "hang":
                import time; time.sleep(30)
            caps = {"loadSession": False}
            if mode == "efforts":
                caps["sessionCapabilities"] = {"close": {}}
            result = {
                "protocolVersion": params.get("protocolVersion"),
                "agentCapabilities": caps,
                "authMethods": [{"id": "oauth", "name": "Log in"}],
                "agentInfo": {"name": "fake-agent", "version": "0.1.0"},
            }
            print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": result}), flush=True)
        elif method == "authenticate" and mode == "signed-out":
            err = {"code": -32603, "message": "Run fake login first."}
            print(json.dumps({"jsonrpc": "2.0", "id": mid, "error": err}), flush=True)
        elif method == "authenticate":
            authed = True
            print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": {}}), flush=True)
        elif method == "session/new":
            if not authed:
                err = {"code": -32000, "message": "Authentication required"}
                print(json.dumps({"jsonrpc": "2.0", "id": mid, "error": err}), flush=True)
                continue
            assert isinstance(params.get("mcpServers"), list)
            result = {
                "sessionId": "sess-1",
                "modes": {
                    # Deliberately NOT the first listed: the probe must lead
                    # with the agent's current mode, whatever the list order.
                    "currentModeId": "plan",
                    "availableModes": [
                        {"id": "build", "name": "Build"},
                        {"id": "plan", "name": "Plan"},
                    ],
                },
                "models": {
                    "currentModelId": "fast",
                    "availableModels": [
                        {"modelId": "fast", "name": "Fast"},
                        {"modelId": "smart", "name": "Smart"},
                    ],
                },
            }
            if mode == "answers":
                result["configOptions"] = [{
                    "id": "model",
                    "category": "model",
                    "currentValue": "fast",
                    "options": [{"value": "fast"}, {"value": "smart"}],
                }]
            if mode == "efforts":
                result["configOptions"] = [{
                    "id": "effort",
                    "category": "thought_level",
                    "currentValue": "medium",
                    "options": [
                        {"value": "default", "name": "Default"},
                        {"value": "low", "name": "Low"},
                        {"value": "medium", "name": "Medium"},
                        {"value": "high", "name": "High"},
                    ],
                }]
            with open(os.environ.get("FAKE_ACP_LOG", os.devnull), "a") as log:
                log.write("cwd " + str(params.get("cwd")) + "\\n")
            print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": result}), flush=True)
        elif method == "session/set_config_option":
            with open(os.environ.get("FAKE_ACP_LOG", os.devnull), "a") as log:
                log.write("model " + str(params.get("value")) + "\\n")
            print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": {}}), flush=True)
        elif method == "session/prompt" and mode == "answers":
            wants = {"sessionId": "sess-1", "options": [
                {"optionId": "y", "kind": "allow_once"},
                {"optionId": "n", "kind": "reject_once"},
            ]}
            print(json.dumps({"jsonrpc": "2.0", "id": 900, "method": "session/request_permission", "params": wants}), flush=True)
            reply = json.loads(sys.stdin.readline())["result"]["outcome"]["optionId"]
            for text in ("You said ", params["prompt"][0]["text"], ", allowed: ", reply):
                update = {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}
                print(json.dumps({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "sess-1", "update": update}}), flush=True)
            print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}}), flush=True)
        elif method == "session/close":
            with open(os.environ.get("FAKE_ACP_LOG", os.devnull), "a") as log:
                log.write("close " + str(params.get("sessionId")) + "\\n")
            print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": {}}), flush=True)
        else:
            err = {"code": -32601, "message": "Method not found"}
            print(json.dumps({"jsonrpc": "2.0", "id": mid, "error": err}), flush=True)
    """
)


@pytest.fixture
def config_path(isolate_user_config: Path) -> Path:
    """The scratch ~/.vicoa/config.json; the rootdir conftest does the patching."""
    return isolate_user_config


@pytest.fixture
def fake_agent(tmp_path: Path) -> list[str]:
    script = tmp_path / "fake_acp_agent.py"
    script.write_text(FAKE_AGENT)
    script.chmod(script.stat().st_mode | stat.S_IXUSR)
    return [sys.executable, str(script)]


def _read(config_path: Path) -> dict:
    return json.loads(config_path.read_text())


# ----------------------------------------------------------------------------
# add / remove / list
# ----------------------------------------------------------------------------


def test_add_from_catalog_entry_writes_the_documented_shape(config_path: Path):
    entry = {
        "id": "goose",
        "label": "goose",
        "description": "Block's agent",
        "command": ["goose", "acp"],
        "install_url": "https://block.github.io/goose/",
        "version": "1.33.1",
    }
    row = provider_ops.provider_add(entry)
    assert "error" not in row
    assert row["id"] == "goose" and row["source"] == "config"

    written = _read(config_path)["agents"]["providers"]["goose"]
    assert written["extends"] == "acp"
    assert written["label"] == "goose"
    assert written["command"] == ["goose", "acp"]
    assert written["description"] == "Block's agent"
    # UI-only fields do not leak into the file; install_url becomes the hint.
    assert "install_url" not in written and "version" not in written
    assert "https://block.github.io/goose/" in written["install_hint"]
    # Spawnable immediately, no daemon restart: the cache is mtime-keyed.
    assert "goose" in generic_acp.effective_acp_agents()


def test_add_keeps_sibling_agents_keys(config_path: Path):
    config_path.write_text(
        json.dumps({"agents": {"other": 1, "providers": {}}, "x": 2})
    )
    provider_ops.provider_add({"id": "amp-acp", "label": "Amp", "command": ["amp-acp"]})
    data = _read(config_path)
    assert data["agents"]["other"] == 1 and data["x"] == 2
    assert "amp-acp" in data["agents"]["providers"]


def test_add_rejects_duplicate_bad_id_and_builtin(config_path: Path):
    ok = provider_ops.provider_add(
        {"id": "goose", "label": "goose", "command": ["goose", "acp"]}
    )
    assert "error" not in ok
    dup = provider_ops.provider_add(
        {"id": "goose", "label": "goose", "command": ["goose", "acp"]}
    )
    assert "already" in dup["error"]
    bad = provider_ops.provider_add({"id": "Goose!", "label": "x", "command": ["x"]})
    assert "must match" in bad["error"]
    builtin = provider_ops.provider_add(
        {"id": "cursor", "label": "x", "command": ["x"]}
    )
    assert "built-in" in builtin["error"]
    missing_cmd = provider_ops.provider_add({"id": "nocmd", "label": "No"})
    assert "command" in missing_cmd["error"]


def test_add_overwrite_replaces(config_path: Path):
    provider_ops.provider_add(
        {"id": "goose", "label": "goose", "command": ["goose", "acp"]}
    )
    row = provider_ops.provider_add(
        {"id": "goose", "label": "Goose v2", "command": ["goose2", "acp"]},
        overwrite=True,
    )
    assert row["label"] == "Goose v2"
    assert _read(config_path)["agents"]["providers"]["goose"]["command"] == [
        "goose2",
        "acp",
    ]


def test_remove_and_enable(config_path: Path):
    provider_ops.provider_add(
        {"id": "goose", "label": "goose", "command": ["goose", "acp"]}
    )
    assert provider_ops.provider_set_enabled("goose", False) == {
        "id": "goose",
        "enabled": False,
    }
    assert "goose" not in generic_acp.effective_acp_agents()
    rows = {r["id"]: r for r in provider_ops.provider_list()["providers"]}
    assert rows["goose"]["enabled"] is False and rows["goose"]["label"] == "goose"

    assert provider_ops.provider_set_enabled("goose", True) == {
        "id": "goose",
        "enabled": True,
    }
    assert "goose" in generic_acp.effective_acp_agents()

    assert provider_ops.provider_remove("goose") == {"id": "goose", "removed": True}
    assert "goose" not in _read(config_path)["agents"]["providers"]
    assert "not in your config" in provider_ops.provider_remove("goose")["error"]
    assert "built in" in provider_ops.provider_remove("cursor")["error"]


# A config `vicoa provider add agoragentic-acp` wrote while the catalog still
# offered it.
_WITHDRAWN_CONFIG = {
    "extends": "acp",
    "label": "Agoragentic",
    "command": ["npx", "-y", "agoragentic-mcp", "--acp"],
    "install_hint": "Runs through npx, so Node.js must be on PATH. Docs: https://agoragentic.com",
    "description": "Agent marketplace",
}


def test_cli_add_refuses_a_withdrawn_catalog_id(config_path: Path, monkeypatch, capsys):
    from vicoa import cli

    monkeypatch.setattr(cli, "check_for_updates", lambda: None)
    monkeypatch.setattr(sys, "argv", ["vicoa", "provider", "add", "agoragentic-acp"])
    with pytest.raises(SystemExit) as exc:
        cli.main()
    assert exc.value.code == 2
    assert "'agoragentic-acp' is not in the catalog" in capsys.readouterr().err
    assert not config_path.exists()


def test_a_provider_added_before_its_entry_was_withdrawn_still_loads(config_path: Path):
    config_path.write_text(
        json.dumps({"agents": {"providers": {"agoragentic-acp": _WITHDRAWN_CONFIG}}})
    )
    rows = {r["id"]: r for r in provider_ops.provider_list()["providers"]}
    row = rows["agoragentic-acp"]
    assert row["source"] == "config" and row["enabled"] is True
    assert row["label"] == "Agoragentic"
    assert row["command"] == _WITHDRAWN_CONFIG["command"]
    assert "agoragentic-acp" in generic_acp.effective_acp_agents()

    assert provider_ops.provider_remove("agoragentic-acp") == {
        "id": "agoragentic-acp",
        "removed": True,
    }
    assert "agoragentic-acp" not in _read(config_path)["agents"]["providers"]


def test_disable_builtin_then_reenable_leaves_no_empty_override(config_path: Path):
    provider_ops.provider_set_enabled("cursor", False)
    assert _read(config_path)["agents"]["providers"]["cursor"] == {"enabled": False}
    assert "cursor" not in generic_acp.effective_acp_agents()
    provider_ops.provider_set_enabled("cursor", True)
    assert "cursor" not in _read(config_path)["agents"]["providers"]
    assert "cursor" in generic_acp.effective_acp_agents()


def test_list_marks_source_and_install_state(
    config_path: Path, fake_agent: list[str], monkeypatch
):
    provider_ops.provider_add({"id": "fake", "label": "Fake", "command": fake_agent})
    provider_ops.provider_add(
        {"id": "ghost", "label": "Ghost", "command": ["definitely-not-a-binary-xyz"]}
    )
    rows = {r["id"]: r for r in provider_ops.provider_list()["providers"]}
    assert rows["cursor"]["source"] == "builtin"
    assert rows["fake"]["source"] == "config" and rows["fake"]["installed"] is True
    assert rows["ghost"]["installed"] is False and rows["ghost"]["binary"] is None


# ----------------------------------------------------------------------------
# probe
# ----------------------------------------------------------------------------


def test_probe_unknown_and_missing_binary(config_path: Path):
    assert "unknown provider" in provider_ops.provider_probe("nope")["error"]
    provider_ops.provider_add(
        {
            "id": "ghost",
            "label": "Ghost",
            "command": ["definitely-not-a-binary-xyz", "acp"],
            "install_hint": "brew install ghost",
        }
    )
    result = provider_ops.provider_probe("ghost")
    assert result["ok"] is False and result["stage"] == "binary"
    assert result["installed"] is False
    assert "brew install ghost" in result["error"]


def test_probe_ok_reports_agent_models_and_modes(
    config_path: Path, fake_agent: list[str]
):
    provider_ops.provider_add({"id": "fake", "label": "Fake", "command": fake_agent})
    result = provider_ops.provider_probe("fake", timeout=20)
    assert result["ok"] is True, result
    assert result["stage"] == "ok"
    assert result["installed"] is True
    assert result["agent"] == {"name": "fake-agent", "version": "0.1.0"}
    assert result["protocol_version"] == 1
    assert result["auth_methods"] == ["oauth"]
    assert result["session_id"] == "sess-1"
    assert result["models"] == [
        {"id": "fast", "label": "Fast"},
        {"id": "smart", "label": "Smart"},
    ]
    # Current mode first — that is what the clients read as the default.
    assert result["modes"] == [
        {"id": "plan", "label": "Plan"},
        {"id": "build", "label": "Build"},
    ]
    assert result["elapsed_ms"] >= 0


def test_probe_authenticates_when_required(config_path: Path, fake_agent: list[str]):
    provider_ops.provider_add(
        {
            "id": "fake",
            "label": "Fake",
            "command": fake_agent,
            "env": {"FAKE_ACP_MODE": "auth"},
        }
    )
    result = provider_ops.provider_probe("fake", timeout=20)
    assert result["ok"] is True, result
    assert result["session_id"] == "sess-1"


def test_probe_says_when_the_agent_is_signed_out(
    config_path: Path, fake_agent: list[str]
):
    provider_ops.provider_add(
        {
            "id": "fake",
            "label": "Fake",
            "command": fake_agent,
            "env": {"FAKE_ACP_MODE": "signed-out"},
        }
    )
    result = provider_ops.provider_probe("fake", timeout=20)
    assert result["ok"] is False and result["stage"] == "session_new"
    assert result["auth_required"] is True
    assert result["auth_message"] == "Run fake login first."


@pytest.mark.parametrize(
    ("message", "terminal", "expected"),
    [
        (
            "ACP Error -32000: Authentication required",
            {"command": "/opt/x/sh", "args": ["login"]},
            {"auth_command": "sh login"},
        ),
        (
            "ACP Error -32000: Authentication required",
            {"command": "/opt/x/not-on-path", "args": ["login"]},
            {"auth_command": "/opt/x/not-on-path login"},
        ),
        ("ACP Error -32000: Authentication required", None, {}),
        (
            "ACP Error -32000: Authentication required: Use its CLI first.",
            None,
            {"auth_message": "Use its CLI first."},
        ),
        (
            "ACP Error -32603: No API key",
            {"command": 7},
            {"auth_message": "No API key"},
        ),
    ],
)
def test_sign_in_needed_names_the_command_or_the_reason(
    message: str, terminal: dict[str, object] | None, expected: dict[str, str]
):
    methods = [{"id": "login", "_meta": {"terminal-auth": terminal}}]
    needed = provider_ops._sign_in_needed(ACPError(message), {"authMethods": methods})
    assert needed == {"auth_required": True, **expected}


def test_probe_not_an_acp_server_stops_at_initialize_with_stderr(
    config_path: Path, fake_agent: list[str]
):
    provider_ops.provider_add(
        {
            "id": "fake",
            "label": "Fake",
            "command": fake_agent,
            "env": {"FAKE_ACP_MODE": "garbage"},
        }
    )
    result = provider_ops.provider_probe("fake", timeout=20)
    assert result["ok"] is False
    assert result["stage"] == "initialize"
    assert "exited with code 2" in result["error"]
    assert "unknown command 'acp'" in result["error"]
    assert result["stderr"] == ["error: unknown command 'acp'"]


def test_probe_times_out_on_a_silent_agent(config_path: Path, fake_agent: list[str]):
    provider_ops.provider_add(
        {
            "id": "fake",
            "label": "Fake",
            "command": fake_agent,
            "env": {"FAKE_ACP_MODE": "hang"},
        }
    )
    result = provider_ops.provider_probe("fake", timeout=2)
    assert result["ok"] is False and result["stage"] == "initialize"
    assert "within 2s" in result["error"]


def test_probe_uses_a_scratch_cwd_and_cleans_it(
    config_path: Path, fake_agent: list[str], tmp_path: Path
):
    provider_ops.provider_add({"id": "fake", "label": "Fake", "command": fake_agent})
    before = {
        p for p in Path(os.environ.get("TMPDIR", "/tmp")).glob("vicoa-provider-probe-*")
    }
    provider_ops.provider_probe("fake", timeout=20)
    after = {
        p for p in Path(os.environ.get("TMPDIR", "/tmp")).glob("vicoa-provider-probe-*")
    }
    assert after <= before


def test_probe_runs_in_the_probe_folder_and_reads_efforts(
    config_path: Path, fake_agent: list[str], tmp_path: Path, monkeypatch
):
    """The probe's session starts in one fixed folder (not a fresh temp dir per
    probe), the model it started on carries the efforts the agent offered, and
    the session is closed when the agent can close one."""
    probe_dir = tmp_path / "probe"
    monkeypatch.setattr(provider_ops, "PROBE_DIR", probe_dir)
    log = tmp_path / "agent.log"
    provider_ops.provider_add(
        {
            "id": "fake",
            "label": "Fake",
            "command": fake_agent,
            "env": {"FAKE_ACP_MODE": "efforts", "FAKE_ACP_LOG": str(log)},
        }
    )
    result = provider_ops.provider_probe("fake", timeout=20)
    assert result["ok"] is True
    assert result["models"] == [
        {
            "id": "fast",
            "label": "Fast",
            "efforts": ["low", "medium", "high"],
            "default_effort": "medium",
        },
        {"id": "smart", "label": "Smart"},
    ]
    lines = log.read_text().splitlines()
    assert lines == [f"cwd {probe_dir}", "close sess-1"]
    assert probe_dir.is_dir()  # kept for the next probe


def test_probe_does_not_close_when_the_agent_cannot(
    config_path: Path, fake_agent: list[str], tmp_path: Path, monkeypatch
):
    monkeypatch.setattr(provider_ops, "PROBE_DIR", tmp_path / "probe")
    log = tmp_path / "agent.log"
    provider_ops.provider_add(
        {
            "id": "fake",
            "label": "Fake",
            "command": fake_agent,
            "env": {"FAKE_ACP_LOG": str(log)},
        }
    )
    assert provider_ops.provider_probe("fake", timeout=20)["ok"] is True
    assert not any(line.startswith("close") for line in log.read_text().splitlines())


# ----------------------------------------------------------------------------
# checks
# ----------------------------------------------------------------------------


def test_checks_share_a_running_probe_and_keep_its_outcome(monkeypatch):
    release = threading.Event()
    calls: list[str] = []
    seen: list[dict] = []

    def slow_probe(*, provider_id: str) -> dict:
        calls.append(provider_id)
        assert release.wait(10)
        return {
            "id": provider_id,
            "ok": True,
            "stage": "ok",
            "installed": True,
            "agent": {"name": "fake", "version": "0.1.0"},
            "models": [{"id": "a", "label": "A"}],
        }

    monkeypatch.setattr(provider_ops, "provider_probe", slow_probe)
    checks = provider_ops.ProviderChecks(seen.append)
    assert checks.status("fake") is None
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(checks.run, "fake")
        while checks.status("fake") is None:
            time.sleep(0.01)
        assert checks.status("fake") == {"running": True}
        second = pool.submit(checks.run, "fake")
        time.sleep(0.05)
        release.set()
        assert first.result(10) is second.result(10)
    assert calls == ["fake"] and len(seen) == 1
    assert checks.status("fake") == {"ok": True, "stage": "ok", "version": "0.1.0"}
    checks.forget("fake")
    assert checks.status("fake") is None


def test_a_failed_check_is_dropped_after_a_while(monkeypatch):
    now = [0.0]
    answer = {
        "ok": False,
        "stage": "session_new",
        "installed": True,
        "error": "needs authentication",
        "auth_required": True,
        "auth_message": "Run fake login first.",
    }
    monkeypatch.setattr(provider_ops, "provider_probe", lambda **_kw: dict(answer))
    checks = provider_ops.ProviderChecks(lambda _result: None, clock=lambda: now[0])
    checks.run("fake")
    status = checks.status("fake")
    assert status is not None and status["auth_required"] is True
    now[0] = provider_ops.FAILED_CHECK_KEPT_SECONDS + 1
    assert checks.status("fake") is None


def test_a_missing_cli_is_not_kept_as_a_check(monkeypatch):
    monkeypatch.setattr(
        provider_ops,
        "provider_probe",
        lambda **_kw: {"ok": False, "stage": "binary", "installed": False},
    )
    checks = provider_ops.ProviderChecks(lambda _result: None)
    checks.run("fake")
    assert checks.status("fake") is None


def test_a_probe_that_raises_can_be_run_again(monkeypatch):
    def boom(**_kw):
        raise RuntimeError("no")

    monkeypatch.setattr(provider_ops, "provider_probe", boom)
    checks = provider_ops.ProviderChecks(lambda _result: None)
    for _ in range(2):
        with pytest.raises(RuntimeError):
            checks.run("fake")
    assert checks.status("fake") is None


# ----------------------------------------------------------------------------
# ask
# ----------------------------------------------------------------------------


def test_ask_picks_the_model_and_lets_the_agent_do_nothing(
    config_path: Path, fake_agent: list[str], tmp_path: Path
):
    log = tmp_path / "acp.log"
    env = {"FAKE_ACP_MODE": "answers", "FAKE_ACP_LOG": str(log)}
    provider_ops.provider_add(
        {"id": "fake", "label": "Fake", "command": fake_agent, "env": env}
    )
    answer = provider_ops.provider_ask("fake", "hello", model="smart", timeout=20)
    assert answer == "You said hello, allowed: n"
    assert "model smart" in log.read_text()


def test_ask_keeps_the_agents_model_when_it_lacks_the_wanted_one(
    config_path: Path, fake_agent: list[str], tmp_path: Path
):
    log = tmp_path / "acp.log"
    env = {"FAKE_ACP_MODE": "answers", "FAKE_ACP_LOG": str(log)}
    provider_ops.provider_add(
        {"id": "fake", "label": "Fake", "command": fake_agent, "env": env}
    )
    provider_ops.provider_ask("fake", "hello", model="gone", timeout=20)
    assert "model" not in log.read_text()


def test_ask_says_when_the_agent_cannot_be_asked(
    config_path: Path, fake_agent: list[str]
):
    with pytest.raises(ACPError, match="unknown provider"):
        provider_ops.provider_ask("nobody", "hello", model=None, timeout=5)
    env = {"FAKE_ACP_MODE": "signed-out"}
    provider_ops.provider_add(
        {"id": "fake", "label": "Fake", "command": fake_agent, "env": env}
    )
    with pytest.raises(ACPError, match="Run fake login first"):
        provider_ops.provider_ask("fake", "hello", model=None, timeout=20)
