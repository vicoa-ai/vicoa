from __future__ import annotations

import json
import os
import sys
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest

from vicoa.machine_daemon import MachineDaemon
from vicoa.rpc import agent_sign_in as si
from vicoa.rpc.agent_sign_in import AgentSignIns

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="the fake CLIs are scripts with a shebang"
)

LINK = "https://claude.ai/oauth/authorize?z-abc"

CLAUDE = f"""
import json, sys
if sys.argv[1:3] == ["auth", "status"]:
    print(json.dumps({{"loggedIn": (here / "signed-in").exists()}}))
    sys.exit(0)
print("Opening browser to sign in…")
print("If the browser didn't open, visit:\\n{LINK}", flush=True)
print("Paste code here if prompted > ", end="", flush=True)
for line in sys.stdin:
    if "#" not in line:
        print("That doesn't look like the full code.", flush=True)
        continue
    if line.strip() == "good#code":
        (here / "signed-in").touch()
        print("Login successful.", flush=True)
        sys.exit(0)
    print("Couldn't log in: That code wasn't accepted.", flush=True)
    sys.exit(1)
"""

AGY = """
import sys
if "--status" in sys.argv:
    print("Error: not signed in; run 'agy login' to sign in")
    sys.exit(1)
print("visit:\\n\\n  https://accounts.google.com/x?" + "&".join(sys.argv[1:]) + "\\n", flush=True)
sys.stdin.read()
"""

CODEX = """
import json, sys
def say(message): print(json.dumps(message), flush=True)
for line in sys.stdin:
    asked = json.loads(line)
    method = asked["method"]
    if method == "account/read":
        say({"id": asked["id"], "result": json.loads((here / "account").read_text())})
    elif method == "account/login/start":
        if (here / "refuses").exists():
            say({"id": asked["id"], "error": {"message": "port 1455 is taken"}})
            continue
        device = asked["params"]["type"] == "chatgptDeviceCode"
        say({"id": asked["id"], "result":
             {"verificationUrl": "https://auth.openai.com/codex/device", "userCode": "AB-CD"}
             if device else {"authUrl": "https://auth.openai.com/oauth"}})
        while not (here / "approved").exists():
            time.sleep(0.01)
        say({"method": "account/login/completed", "params": {"success": True}})
    elif "id" in asked:
        say({"id": asked["id"], "result": {}})
"""


class Harness:
    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.signed_in: list[str] = []
        self.now = 0.0
        self.sign_ins = AgentSignIns(
            binary_for=self.binary,
            env_for=lambda _agent, _binary: {"PATH": os.environ["PATH"]},
            on_signed_in=self.signed_in.append,
            clock=lambda: self.now,
        )

    def install(self, agent: str, script: str) -> None:
        path = self.folder / agent
        path.write_text(
            f"#!{sys.executable}\nimport pathlib, time\n"
            f"here = pathlib.Path({str(self.folder)!r})\n{script}"
        )
        path.chmod(0o755)

    def binary(self, agent: str) -> str | None:
        path = self.folder / agent
        return str(path) if path.exists() else None

    def process(self, sign_in: dict[str, Any]) -> Any:
        found = self.sign_ins._find(sign_in["id"])
        assert found is not None
        return found.process


@pytest.fixture
def h(tmp_path: Path) -> Iterator[Harness]:
    harness = Harness(tmp_path)
    yield harness
    for sign_in in harness.sign_ins._sign_ins.values():
        if sign_in.running:
            sign_in.stop()


def eventually(ready: Callable[[], bool]) -> None:
    end = time.monotonic() + 5
    while not ready():
        assert time.monotonic() < end, "it never happened"
        time.sleep(0.01)


def test_claude_takes_the_code_the_page_shows(h: Harness) -> None:
    h.install("claude", CLAUDE)
    assert h.sign_ins.signed_in_many(["claude"]) == {"claude": False}

    started = h.sign_ins.start("claude", browser=False)
    assert started["phase"] == "waiting"
    assert started["url"] == LINK
    assert started["takes_code"] and started["opens_page"]

    refused = h.sign_ins.submit_code(started["id"], "half")
    assert refused["phase"] == "waiting"
    assert refused["refused"] == "That doesn't look like the full code."

    done = h.sign_ins.submit_code(started["id"], " good#\ncode ")
    assert done["phase"] == "done"
    assert "refused" not in done
    eventually(lambda: h.signed_in == ["claude"])
    assert h.sign_ins.signed_in_many(["claude"]) == {"claude": True}


def test_a_code_claude_gives_up_on_ends_the_sign_in(h: Harness) -> None:
    h.install("claude", CLAUDE)
    started = h.sign_ins.start("claude", browser=False)
    failed = h.sign_ins.submit_code(started["id"], "bad#code")
    assert failed["phase"] == "failed"
    assert failed["error"] == "Couldn't log in: That code wasn't accepted."
    assert h.signed_in == []


@pytest.mark.parametrize("browser", [True, False])
def test_antigravity_opens_the_browser_here_or_takes_a_code(
    h: Harness, browser: bool
) -> None:
    h.install("antigravity", AGY)
    started = h.sign_ins.start("antigravity", browser=browser)
    asked = "login" if browser else "login&--no-browser"
    assert started["url"] == f"https://accounts.google.com/x?{asked}"
    assert started["opens_page"] is browser
    assert started["takes_code"] is not browser


@pytest.mark.parametrize(
    ("browser", "shown"),
    [
        (True, {"url": "https://auth.openai.com/oauth"}),
        (False, {"url": "https://auth.openai.com/codex/device", "user_code": "AB-CD"}),
    ],
)
def test_codex_says_when_the_page_is_done(
    h: Harness, browser: bool, shown: dict[str, str]
) -> None:
    h.install("codex", CODEX)
    started = h.sign_ins.start("codex", browser=browser)
    assert {k: started.get(k) for k in shown} == shown
    assert not started["takes_code"] and not started["opens_page"]

    (h.folder / "approved").touch()
    eventually(lambda: h.sign_ins.status(started["id"])["phase"] == "done")
    eventually(lambda: h.signed_in == ["codex"])


def test_codex_refusing_to_start_is_the_error(h: Harness) -> None:
    h.install("codex", CODEX)
    (h.folder / "refuses").touch()
    failed = h.sign_ins.start("codex", browser=True)
    assert failed["phase"] == "failed"
    assert failed["error"] == "Codex refused: port 1455 is taken."


def test_a_cli_that_prints_no_link_shows_what_it_said(
    h: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(si, "RPC_WAIT_SECONDS", 1.0)
    h.install("claude", 'print("Pick an account", flush=True); time.sleep(60)')
    started = h.sign_ins.start("claude", browser=True)
    assert started["phase"] == "starting"
    assert started["output"] == "Pick an account"


def test_a_cli_too_old_to_sign_in_fails_with_its_own_words(h: Harness) -> None:
    h.install("claude", 'raise SystemExit("error: unknown command auth")')
    failed = h.sign_ins.start("claude", browser=True)
    assert (failed["phase"], failed["error"]) == (
        "failed",
        "error: unknown command auth",
    )


def test_cancelling_a_replaced_sign_in_leaves_the_new_one_running(h: Harness) -> None:
    h.install("claude", CLAUDE)
    first = h.sign_ins.start("claude", browser=True)
    second = h.sign_ins.start("claude", browser=True)
    h.sign_ins.cancel(first["id"])
    assert h.sign_ins.status(second["id"])["phase"] == "waiting"
    h.sign_ins.cancel(second["id"])


def test_starting_again_and_cancelling_end_the_process(h: Harness) -> None:
    h.install("claude", CLAUDE)
    first = h.sign_ins.start("claude", browser=True)
    process = h.process(first)
    second = h.sign_ins.start("claude", browser=True)
    eventually(lambda: process.poll() is not None)
    assert "error" in h.sign_ins.status(first["id"])

    process = h.process(second)
    h.sign_ins.cancel(second["id"])
    eventually(lambda: process.poll() is not None)
    assert h.sign_ins.status(second["id"])["phase"] == "failed"
    assert h.signed_in == []


def test_only_agents_with_a_sign_in_and_a_cli(h: Harness) -> None:
    h.install("opencode", "")
    assert "error" in h.sign_ins.start("opencode", browser=True)
    assert "error" in h.sign_ins.start("claude", browser=True)
    assert h.sign_ins.signed_in_many(["opencode", "claude"]) == {}


@pytest.mark.parametrize(
    ("account", "signed_in"),
    [
        ({"account": None, "requiresOpenaiAuth": True}, False),
        ({"account": {"type": "chatgpt"}, "requiresOpenaiAuth": True}, True),
        ({"account": None, "requiresOpenaiAuth": False}, True),
    ],
    ids=["signed out", "signed in", "own model server"],
)
def test_codex_signed_in(h: Harness, account: dict[str, Any], signed_in: bool) -> None:
    h.install("codex", CODEX)
    (h.folder / "account").write_text(json.dumps(account))
    assert h.sign_ins.signed_in_many(["codex"]) == {"codex": signed_in}


def test_signed_in_is_remembered_for_a_while(h: Harness) -> None:
    h.install("claude", CLAUDE)
    h.install("antigravity", AGY)
    both = {"claude": False, "antigravity": False}
    assert h.sign_ins.signed_in_many(["claude", "antigravity"]) == both
    (h.folder / "signed-in").touch()
    assert h.sign_ins.signed_in_many(["claude"]) == {"claude": False}
    h.now += si.STATUS_KEPT_SECONDS
    assert h.sign_ins.signed_in_many(["claude"]) == {"claude": True}


def test_a_cli_that_cannot_say_is_left_out(h: Harness) -> None:
    h.install("claude", 'print("unknown command")')
    h.install("antigravity", 'raise SystemExit("flag provided but not defined")')
    assert h.sign_ins.signed_in_many(["claude", "antigravity"]) == {}


def test_the_daemon_routes_a_sign_in(
    h: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    daemon = MachineDaemon(api_key="test-key", base_url="http://localhost:0")
    monkeypatch.setattr(daemon, "_agent_sign_ins", h.sign_ins)
    h.install("claude", CLAUDE)

    def ask(method: str, **params: Any) -> dict[str, Any]:
        assert method in daemon._supported_rpc_methods()
        return daemon._handle_rpc_request({"method": method, "params": params})

    assert "agent-sign-in" in daemon._capabilities()
    started = ask("agent-sign-in", agent="claude", browser=True)
    assert ask("agent-sign-in-status", id=started["id"])["phase"] == "waiting"
    assert "refused" in ask("agent-sign-in-code", id=started["id"], code="half")
    assert ask("agent-sign-in-cancel", id=started["id"]) == {"ok": True}
    assert ask("agent-sign-in-status", id=started["id"])["phase"] == "failed"
