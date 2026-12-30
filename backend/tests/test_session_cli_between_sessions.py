"""``vicoa session`` run by an agent inside a session: `message`, `start`, `ls`."""

from __future__ import annotations

import io
import json
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from protocol.session_messages import parse_session_message
from vicoa import cli
from vicoa.commands import instance, session_message
from vicoa.commands._api import RequestError

OWN = "11111111-1111-4111-8111-111111111111"
OTHER = "22222222-2222-4222-8222-222222222222"
PROMPT = "33333333-3333-4333-8333-333333333333"

MACHINE = {
    "machine_id": "m-1",
    "display_name": "desk",
    "last_heartbeat_at": "2999-01-01T00:00:00Z",
    "metadata": {"capabilities": ["worktree-spawn-request"]},
}


class FakeServer:
    def __init__(self) -> None:
        self.sent: list[tuple[str, str, Any]] = []
        self.replies: dict[tuple[str, str], Any] = {
            ("GET", "/machines"): {"machines": [MACHINE]},
            ("GET", "/agent-models"): {"agent_models": {}, "agent_modes": {}},
            ("POST", "/spawn-requests"): {
                "request_id": "r",
                "agent_instance_id": OTHER,
                "started_by_session_id": OWN,
            },
            ("POST", "/session-messages"): {"status": "delivered", "message_id": "m"},
            ("POST", "/messages/user"): {"success": True},
            ("GET", f"/agent-instances/{OWN}"): {"name": "Ship the plan"},
        }

    def request(
        self, args: Any, api_key: str, method: str, endpoint: str, **kw: Any
    ) -> Any:
        self.sent.append((method, endpoint, kw.get("json") or kw.get("params")))
        for (known_method, tail), reply in self.replies.items():
            if method == known_method and endpoint.endswith(tail):
                if isinstance(reply, RequestError):
                    raise reply
                return reply
        raise AssertionError(f"unexpected {method} {endpoint}")

    def runs_on(self, **session_config: str) -> None:
        self.replies["GET", f"/agent-instances/{OWN}"] = {
            "session_config": session_config
        }

    def body(self, tail: str) -> dict:
        return next(body for _, path, body in self.sent if path.endswith(tail))


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> FakeServer:
    fake = FakeServer()
    for module in (instance, session_message):
        monkeypatch.setattr(module, "request", fake.request)
    monkeypatch.setattr(instance, "_local_machine_id", lambda args: "m-1")
    monkeypatch.setenv("VICOA_API_KEY", "key")
    monkeypatch.setenv("VICOA_AGENT_INSTANCE_ID", OWN)
    return fake


Run = Callable[..., int]


@pytest.fixture
def run(server: FakeServer, monkeypatch: pytest.MonkeyPatch) -> Run:
    def run_session(*argv: str) -> int:
        monkeypatch.setattr("sys.argv", ["vicoa", "session", *argv])
        with pytest.raises(SystemExit) as exit_:
            cli.main()
            raise SystemExit(0)
        code = exit_.value.code
        return code if isinstance(code, int) else 0

    return run_session


class TestMessage:
    def test_is_sent_as_this_session(
        self, run: Run, server: FakeServer, capsys
    ) -> None:
        assert run("message", OTHER, "done") == 0

        body = server.body("/session-messages")
        assert body["from_session_id"] == OWN
        assert body["content"] == "done"
        assert body["event_key"].startswith("cli:")
        assert "answers" not in body
        assert "Delivered" in capsys.readouterr().out

    def test_says_when_it_left_a_prompt_open(
        self, run: Run, server: FakeServer, capsys
    ) -> None:
        server.replies[("POST", "/session-messages")] = {
            "status": "delivered",
            "message_id": "m",
            "open_prompt_id": PROMPT,
        }

        assert run("message", OTHER, "go ahead") == 0

        out = capsys.readouterr().out
        assert "Delivered" not in out
        assert f"vicoa session message {OTHER} --answer {PROMPT}" in out

    def test_text_from_standard_input(
        self, run: Run, server: FakeServer, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr("sys.stdin", io.StringIO("ran `make` for $HOME\n"))

        run("message", OTHER, "-")

        assert server.body("/session-messages")["content"] == "ran `make` for $HOME"

    def test_an_answer_names_its_prompt(self, run: Run, server: FakeServer) -> None:
        run("message", OTHER, "--answer", PROMPT, "Allow once")

        body = server.body("/session-messages")
        assert (body["answers"], body["content"]) == (PROMPT, "Allow once")

    def test_an_answer_that_comes_too_late(
        self, run: Run, server: FakeServer, capsys
    ) -> None:
        server.replies["POST", "/session-messages"] = RequestError(
            409, "no longer open"
        )

        assert run("message", OTHER, "--answer", PROMPT, "Allow once") == 1
        assert "no longer open" in capsys.readouterr().err
        assert len(server.sent) == 1

    @pytest.mark.parametrize(
        ("reply", "said"),
        [
            ({"status": "stored", "detail": "machine offline"}, "machine offline"),
            ({"status": "resumed"}, "starting again"),
        ],
    )
    def test_says_what_became_of_it(
        self, run: Run, server: FakeServer, capsys, reply: dict, said: str
    ) -> None:
        server.replies["POST", "/session-messages"] = reply

        assert run("message", OTHER, "done") == 0
        assert said in capsys.readouterr().out

    @pytest.mark.parametrize("inside", [True, False])
    def test_as_the_user(
        self,
        run: Run,
        server: FakeServer,
        monkeypatch: pytest.MonkeyPatch,
        inside: bool,
    ) -> None:
        if not inside:
            monkeypatch.delenv("VICOA_AGENT_INSTANCE_ID")

        run("message", OTHER, "continue", *(["--as-user"] if inside else []))

        assert server.body("/messages/user") == {
            "agent_instance_id": OTHER,
            "content": "continue",
        }

    def test_only_a_session_answers_prompts(self, run: Run, server: FakeServer) -> None:
        assert run("message", OTHER, "--as-user", "--answer", PROMPT, "Yes") == 2
        assert server.sent == []

    def test_a_missing_session_is_not_an_older_server(
        self, run: Run, server: FakeServer
    ) -> None:
        server.replies["POST", "/session-messages"] = RequestError(
            404, f"Session {OTHER} not found"
        )

        assert run("message", OTHER, "done") == 1
        assert len(server.sent) == 1

    def test_an_older_server_gets_it_as_a_user_message(
        self, run: Run, server: FakeServer, capsys
    ) -> None:
        server.replies["POST", "/session-messages"] = RequestError(404, "Not Found")

        assert run("message", OTHER, "done") == 0

        header = parse_session_message(server.body("/messages/user")["content"])
        assert header == (OWN, "Ship the plan", "done")
        assert "doesn't know messages between sessions" in capsys.readouterr().err

    def test_an_older_server_cannot_check_an_answer(
        self, run: Run, server: FakeServer
    ) -> None:
        server.replies["POST", "/session-messages"] = RequestError(404, "Not Found")

        assert run("message", OTHER, "--answer", PROMPT, "Yes") == 1
        assert len(server.sent) == 1


class TestStart:
    def test_links_to_this_session_and_does_not_ask(
        self, run: Run, server: FakeServer, tmp_path: Path, capsys
    ) -> None:
        run("start", "--dir", str(tmp_path), "--agent", "codex", "--prompt", "Go")

        body = server.body("/spawn-requests")
        assert body["started_by_session_id"] == OWN
        assert body["metadata"] == {"permission_mode": "bypassPermissions"}
        said = capsys.readouterr()
        assert "bypassPermissions" in said.err
        assert "end your turn" in said.out

    def test_a_chosen_mode_stays(
        self, run: Run, server: FakeServer, tmp_path: Path
    ) -> None:
        run("start", "--dir", str(tmp_path), "--permission-mode", "plan")

        assert server.body("/spawn-requests")["metadata"]["permission_mode"] == "plan"

    def test_an_agent_without_such_a_mode_keeps_its_own(
        self, run: Run, server: FakeServer, tmp_path: Path
    ) -> None:
        run("start", "--dir", str(tmp_path), "--agent", "opencode")

        assert "metadata" not in server.body("/spawn-requests")

    @pytest.mark.parametrize("detached", [True, False])
    def test_independent(
        self,
        run: Run,
        server: FakeServer,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        capsys,
        detached: bool,
    ) -> None:
        if not detached:
            monkeypatch.delenv("VICOA_AGENT_INSTANCE_ID")

        run("start", "--dir", str(tmp_path), *(["--detached"] if detached else []))

        body = server.body("/spawn-requests")
        assert body == {"directory": str(tmp_path), "agent": "claude"}
        assert "end your turn" not in capsys.readouterr().out

    @pytest.mark.parametrize(
        ("flags", "agent", "model", "effort"),
        [
            ([], "codex", "gpt-6-astra", "high"),
            (["--agent", "codex"], "codex", "gpt-6-astra", "high"),
            (["--effort", "low"], "codex", "gpt-6-astra", "low"),
            (["--model", "gpt-6-luna"], "codex", "gpt-6-luna", None),
            (["--agent", "claude"], "claude", None, None),
            (["--agent", "codex", "--model", "m"], "codex", "m", None),
            (["--detached"], "codex", "gpt-6-astra", "high"),
        ],
    )
    def test_runs_on_what_this_session_does_unless_told_otherwise(
        self,
        run: Run,
        server: FakeServer,
        tmp_path: Path,
        flags: list[str],
        agent: str,
        model: str | None,
        effort: str | None,
    ) -> None:
        server.runs_on(
            agent="codex",
            model="gpt-6-luna",
            current_model="gpt-6-astra",
            reasoning_effort="high",
            permission_mode="readOnly",
        )

        run("start", "--dir", str(tmp_path), *flags)

        body = server.body("/spawn-requests")
        config = body.get("metadata", {})
        assert body["agent"] == agent
        assert config.get("model") == model
        assert (
            config.get("reasoning_effort") or config.get("thinking_effort")
        ) == effort
        assert config.get("permission_mode") != "readOnly"

    def test_says_what_it_runs_on(
        self, run: Run, server: FakeServer, tmp_path: Path, capsys
    ) -> None:
        server.runs_on(agent="opencode", current_model="anthropic/claude-opus-5-6")

        run("start", "--dir", str(tmp_path))

        said = capsys.readouterr().err
        assert "Runs on opencode, anthropic/claude-opus-5-6." in said
        assert "isn't a catalog model" not in said

    def test_an_agent_the_user_added(
        self, run: Run, server: FakeServer, tmp_path: Path
    ) -> None:
        server.runs_on(agent="my-agent", current_model="fast")

        assert run("start", "--dir", str(tmp_path)) == 0

        body = server.body("/spawn-requests")
        assert (body["agent"], body["metadata"]) == ("my-agent", {"model": "fast"})

    def test_a_terminal_session_that_recorded_no_settings(
        self, run: Run, server: FakeServer, tmp_path: Path
    ) -> None:
        server.replies["GET", f"/agent-instances/{OWN}"] = {
            "agent_type_name": "OpenCode"
        }

        run("start", "--dir", str(tmp_path))

        assert server.body("/spawn-requests")["agent"] == "opencode"

    def test_a_session_the_server_does_not_know_brings_nothing(
        self, run: Run, server: FakeServer, tmp_path: Path
    ) -> None:
        """The command goes to another server or account than this session is on."""
        server.replies["GET", f"/agent-instances/{OWN}"] = RequestError(
            404, "Agent instance not found"
        )

        assert run("start", "--dir", str(tmp_path), "--detached") == 0

        assert server.body("/spawn-requests") == {
            "directory": str(tmp_path),
            "agent": "claude",
        }

    def test_a_failed_lookup_starts_nothing(
        self, run: Run, server: FakeServer, tmp_path: Path, capsys
    ) -> None:
        server.replies["GET", f"/agent-instances/{OWN}"] = RequestError(500, "Oops")

        assert run("start", "--dir", str(tmp_path), "--detached") == 1

        assert "Oops (HTTP 500)" in capsys.readouterr().err
        assert not [path for method, path, _ in server.sent if method == "POST"]

    def test_an_effort_the_other_computer_does_not_take_is_left_out(
        self, run: Run, server: FakeServer, tmp_path: Path, capsys
    ) -> None:
        server.runs_on(agent="codex", model="gpt-6-astra", reasoning_effort="max")
        server.replies["GET", "/agent-models"] = {
            "agent_models": {"codex": [{"id": "gpt-6-astra", "efforts": ["low"]}]}
        }

        assert run("start", "--dir", str(tmp_path)) == 0

        config = server.body("/spawn-requests")["metadata"]
        assert config["model"] == "gpt-6-astra"
        assert "reasoning_effort" not in config
        assert "doesn't take this session's effort 'max'" in capsys.readouterr().err

    @pytest.mark.parametrize(
        ("runs_as", "model", "effort"),
        [("p-1", "claude-sonnet-5-6", "low"), ("p-2", "claude-opus-5-6", "max")],
    )
    def test_a_saved_agent_brings_its_own_settings_except_to_itself(
        self,
        run: Run,
        server: FakeServer,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        runs_as: str,
        model: str,
        effort: str,
    ) -> None:
        scout = {
            "id": "p-1",
            "agent": "claude",
            "config": {
                "model": "claude-opus-5-6",
                "thinking_effort": "max",
                "permission_mode": "plan",
            },
        }
        monkeypatch.setattr(
            "vicoa.commands.agent.resolve_profile_by_name", lambda *_: scout
        )
        server.runs_on(agent="claude", model="claude-sonnet-5-6", thinking_effort="low")
        server.replies["GET", f"/agent-instances/{OWN}"]["agent_profile_id"] = runs_as

        run("start", "--dir", str(tmp_path), "--agent-profile", "Scout")

        config = server.body("/spawn-requests")["metadata"]
        assert (config["model"], config["thinking_effort"]) == (model, effort)
        assert config["permission_mode"] == "plan"

    @pytest.mark.parametrize(
        ("usual", "flags", "starts_on", "says"),
        [
            ("m-2", [], "m-1", "Scout usually runs on studio."),
            ("m-2", ["--machine", "studio"], "m-2", None),
            ("m-2", ["--machine", "desk"], "m-1", None),
            ("m-1", [], "m-1", None),
            ("m-removed", [], "m-1", None),
            (None, [], "m-1", None),
        ],
    )
    def test_a_saved_agent_starts_here_and_says_where_it_usually_runs(
        self,
        run: Run,
        server: FakeServer,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        capsys,
        usual: str | None,
        flags: list[str],
        starts_on: str,
        says: str | None,
    ) -> None:
        scout = {
            "id": "p-1",
            "name": "Scout",
            "agent": "claude",
            "config": {},
            "default_machine_id": usual,
        }
        monkeypatch.setattr(
            "vicoa.commands.agent.resolve_profile_by_name", lambda *_: scout
        )
        studio = {**MACHINE, "machine_id": "m-2", "display_name": "studio"}
        server.replies["GET", "/machines"] = {"machines": [MACHINE, studio]}

        run("start", "--dir", str(tmp_path), "--agent-profile", "Scout", *flags)

        assert server.body(f"/machines/{starts_on}/spawn-requests")
        said = capsys.readouterr().err
        assert says in said if says else "usually runs on" not in said

    def test_prompt_from_standard_input(
        self,
        run: Run,
        server: FakeServer,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr("sys.stdin", io.StringIO("Review `main`\n"))

        run("start", "--dir", str(tmp_path), "--prompt", "-")

        assert server.body("/spawn-requests")["prompt"] == "Review `main`"

    @pytest.mark.parametrize(
        ("flag", "asked"),
        [
            (["--worktree", "fix-login"], {"new": True, "name": "fix-login"}),
            (["--worktree"], {"new": True}),
        ],
    )
    def test_a_new_worktree(
        self,
        run: Run,
        server: FakeServer,
        tmp_path: Path,
        flag: list[str],
        asked: dict,
    ) -> None:
        run("start", "--dir", str(tmp_path), *flag)

        assert server.body("/spawn-requests")["metadata"]["worktree"] == asked

    def test_a_new_worktree_on_an_older_daemon(
        self, run: Run, server: FakeServer, tmp_path: Path, capsys
    ) -> None:
        server.replies["GET", "/machines"] = {
            "machines": [{**MACHINE, "metadata": {"capabilities": ["worktree"]}}]
        }

        assert run("start", "--dir", str(tmp_path), "--worktree") == 1
        assert "too old" in capsys.readouterr().err
        assert not any(path.endswith("/spawn-requests") for _, path, _ in server.sent)

    def test_setup_commands_nobody_approved(
        self,
        run: Run,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        capsys,
    ) -> None:
        from vicoa.rpc.worktree_trust import grant_repo_trust

        monkeypatch.setenv("HOME", str(tmp_path / "home"))
        repo = tmp_path / "app"
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        (repo / "vicoa.json").write_text(json.dumps({"worktree": {"setup": ["true"]}}))

        run("start", "--dir", str(repo), "--worktree")
        assert "aren't approved" in capsys.readouterr().out

        grant_repo_trust(str(repo))
        run("start", "--dir", str(repo), "--worktree")
        assert "aren't approved" not in capsys.readouterr().out

    def test_an_older_server_does_not_link_it(
        self, run: Run, server: FakeServer, tmp_path: Path, capsys
    ) -> None:
        server.replies["POST", "/spawn-requests"] = {
            "request_id": "r",
            "agent_instance_id": OTHER,
        }

        run("start", "--dir", str(tmp_path))

        assert "check on it yourself" in capsys.readouterr().out


class TestList:
    @staticmethod
    def _rows() -> dict:
        def row(id_: str, starter: str | None) -> dict:
            metadata = {"started_by_session_id": starter} if starter else None
            return {"id": id_, "instance_metadata": metadata}

        return {"items": [row(OTHER, OWN), row(PROMPT, None)], "total": 2}

    def test_started_by_me(self, run: Run, server: FakeServer, capsys) -> None:
        server.replies["GET", "/agent-instances"] = self._rows()

        run("ls", "--started-by", "me", "--json")

        assert server.body("/agent-instances")["started_by"] == OWN
        said = capsys.readouterr()
        # An older server returns every session.
        assert [item["id"] for item in json.loads(said.out)["items"]] == [OTHER]
        assert "doesn't know --started-by" in said.err

    def test_me_needs_a_session(
        self, run: Run, server: FakeServer, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.delenv("VICOA_AGENT_INSTANCE_ID")

        assert run("ls", "--started-by", "me") == 2
        assert server.sent == []
