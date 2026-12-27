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
