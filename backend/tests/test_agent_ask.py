"""The ``ask-agent`` RPC, against a script that stands in for each agent's CLI."""

from __future__ import annotations

import json
import sys
import threading
from pathlib import Path

import pytest

from protocol.agent_ask import ASK_METHOD, BUSY
from vicoa.machine_daemon import MachineDaemon
from vicoa.rpc import agent_ask
from vicoa.rpc.agent_ask import AgentQuestions, AskError, ask

FAKE_CLI = """#!{python}
import json, os, sys, time
stdin = sys.stdin.read()
with open(os.environ["FAKE_LOG"], "a") as log:
    config = os.environ.get("OPENCODE_CONFIG_CONTENT")
    log.write(json.dumps({{"argv": sys.argv[1:], "stdin": stdin, "config": config, "cwd": os.getcwd()}}) + "\\n")
if os.environ.get("FAKE_SLEEP"):
    time.sleep(float(os.environ["FAKE_SLEEP"]))
sys.stdout.write(os.environ.get("FAKE_STDOUT", ""))
sys.stderr.write(os.environ.get("FAKE_STDERR", ""))
sys.exit(int(os.environ.get("FAKE_EXIT", "0")))
"""


class FakeCli:
    def __init__(self, folder: Path) -> None:
        self.binary = str(folder / "agent")
        self.log = folder / "log"
        Path(self.binary).write_text(FAKE_CLI.format(python=sys.executable))
        Path(self.binary).chmod(0o755)

    def ask(
        self,
        agent: str,
        stdout: str,
        *,
        model: str | None = None,
        timeout: float = 20.0,
        **more: str,
    ) -> str:
        env = {"FAKE_LOG": str(self.log), "FAKE_STDOUT": stdout, **more}
        return ask(
            agent,
            "What is new?",
            model=model,
            binary=self.binary,
            env=env,
            timeout=timeout,
        )

    def runs(self) -> list[dict]:
        return [json.loads(line) for line in self.log.read_text().splitlines()]


@pytest.fixture
def cli(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FakeCli:
    monkeypatch.setattr(agent_ask, "PROBE_DIR", tmp_path / "probe")
    return FakeCli(tmp_path)


def _lines(*messages: dict) -> str:
    return "\n".join(["a banner", *(json.dumps(m) for m in messages)])


def test_claude_is_asked_without_tools_or_a_saved_session(cli: FakeCli) -> None:
    answer = json.dumps({"type": "result", "is_error": False, "result": "Nothing."})
    assert cli.ask("claude", answer, model="claude-opus-5-6") == "Nothing."
    (run,) = cli.runs()
    argv = run["argv"]
    assert argv[argv.index("--tools") + 1] == ""
    assert "--no-session-persistence" in argv
    assert argv[argv.index("--model") + 1] == "claude-opus-5-6"
    assert run["stdin"] == "What is new?"
    assert Path(run["cwd"]).name == "probe"


def test_claude_saying_the_plan_is_used_up_is_no_answer(cli: FakeCli) -> None:
    notice = {"type": "result", "is_error": True, "result": "You've hit your limit"}
    with pytest.raises(AskError, match="hit your limit"):
        cli.ask("claude", json.dumps(notice), FAKE_EXIT="1")


def test_codex_leaves_no_session_and_cannot_write(cli: FakeCli) -> None:
    assert cli.ask("codex", "Nothing.\n", model="gpt-6").strip() == "Nothing."
    argv = cli.runs()[0]["argv"]
    assert argv[0] == "exec" and argv[-1] == "-"
    assert "--ephemeral" in argv
    assert argv[argv.index("--sandbox") + 1] == "read-only"


@pytest.mark.parametrize("agent", ["pi", "omp"])
def test_the_pi_agents_get_no_tools(cli: FakeCli, agent: str) -> None:
    assert cli.ask(agent, "Nothing.") == "Nothing."
    argv = cli.runs()[0]["argv"]
    assert "--no-tools" in argv and "--no-session" in argv
    assert "--model" not in argv


def test_the_agents_own_default_is_not_passed_on(cli: FakeCli) -> None:
    cli.ask("codex", "Nothing.", model="default")
    assert "--model" not in cli.runs()[0]["argv"]


def test_antigravity_answers_in_its_result(cli: FakeCli) -> None:
    answer = _lines(
        {"event": "init"},
        {"event": "result", "result": {"status": "SUCCESS", "response": "Nothing."}},
    )
    assert cli.ask("antigravity", answer) == "Nothing."
    sent = json.loads(cli.runs()[0]["stdin"])
    assert sent["message"]["content"].endswith("What is new?")
    failed = _lines({"event": "result", "result": {"error": "Out of quota"}})
    with pytest.raises(AskError, match="Out of quota"):
        cli.ask("antigravity", failed)


def test_opencode_may_run_nothing_and_its_session_is_deleted(cli: FakeCli) -> None:
    answer = _lines(
        {"type": "step_start", "sessionID": "ses_1"},
        {"type": "text", "sessionID": "ses_1", "part": {"text": "Nothing."}},
    )
    given = json.dumps({"model": "a/b", "permission": {"bash": "allow"}})
    assert cli.ask("opencode", answer, OPENCODE_CONFIG_CONTENT=given) == "Nothing."
    asked, deleted = cli.runs()
    assert json.loads(asked["config"]) == {"model": "a/b", "permission": {"*": "deny"}}
    assert deleted["argv"] == ["session", "delete", "ses_1"]


def test_a_failure_carries_what_the_cli_said(cli: FakeCli) -> None:
    with pytest.raises(AskError, match="please sign in"):
        cli.ask("codex", "", FAKE_EXIT="1", FAKE_STDERR="please sign in")
    with pytest.raises(AskError, match="is empty"):
        cli.ask("codex", "  \n")


def test_an_agent_that_never_answers_is_given_up_on(cli: FakeCli) -> None:
    with pytest.raises(AskError, match="no answer within"):
        cli.ask("codex", "Nothing.", timeout=0.5, FAKE_SLEEP="30")


def test_an_agent_that_is_not_installed(cli: FakeCli) -> None:
    with pytest.raises(AskError, match="not installed"):
        ask("claude", "What is new?", model=None, binary=None, env={})


def test_one_question_at_a_time(monkeypatch: pytest.MonkeyPatch) -> None:
    asked, answer = threading.Event(), threading.Event()

    def _ask(*_args: object, **_more: object) -> str:
        asked.set()
        answer.wait(10)
        return "Nothing."

    monkeypatch.setattr(agent_ask, "ask", _ask)
    questions = AgentQuestions(binary_for=lambda _: "/bin/x", env_for=lambda *_: {})
    params = {"agent": "claude", "prompt": "What is new?"}
    first: list[dict] = []
    thread = threading.Thread(target=lambda: first.append(questions.rpc(params)))
    thread.start()
    assert asked.wait(10)
    assert questions.rpc(params)["error_code"] == BUSY
    answer.set()
    thread.join(10)
    assert first == [{"text": "Nothing."}]
    assert questions.rpc(params) == {"text": "Nothing."}


def test_the_daemon_serves_it() -> None:
    daemon = MachineDaemon(api_key="test-key", base_url="http://localhost:0")
    assert ASK_METHOD in daemon._supported_rpc_methods()
    answer = daemon._handle_rpc_request({"method": ASK_METHOD, "params": {}})
    assert "required" in answer["error"]
