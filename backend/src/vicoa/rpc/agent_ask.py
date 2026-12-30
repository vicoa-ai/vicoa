"""One question to a coding agent on this machine (``protocol/agent_ask.py``).

The server asks this way for work on what a user and an agent wrote, so it is
done by the user's own agent on the user's own plan. The question is no session:
the agent gets no tools and, where its CLI can do without, keeps no record of it.
"""

from __future__ import annotations

import json
import logging
import subprocess
import threading
from dataclasses import dataclass
from typing import Any, Callable, Iterator, Mapping, Optional

from protocol.agent_ask import BUSY, TIMEOUT_SECONDS
from vicoa.rpc.agent_models import PROBE_DIR
from vicoa.rpc.worktree_setup import own_process_group, terminate_tree

logger = logging.getLogger(__name__)

_SYSTEM_PROMPT = (
    "You work on the text you are given and answer with text alone. "
    "You have no tools and nobody to ask."
)

#: Models that stand for "the agent's own default".
_NO_MODEL = frozenset({"", "default", "auto"})


class AskError(RuntimeError):
    """The agent could not be asked, or gave no answer."""


@dataclass(frozen=True)
class _Finished:
    code: int
    stdout: str
    stderr: str

    def failure(self) -> str:
        said = (self.stderr.strip() or self.stdout.strip())[-400:]
        return f"exited {self.code}: {said}"

    def text(self) -> str:
        if self.code != 0:
            raise AskError(self.failure())
        return self.stdout

    def messages(self) -> Iterator[dict[str, Any]]:
        """The JSON objects among its lines; the rest is banners and logs."""
        for line in self.stdout.splitlines():
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if isinstance(message, dict):
                yield message


@dataclass(frozen=True)
class _Cli:
    binary: str
    env: Mapping[str, str]
    timeout: float

    def run(self, *args: str, stdin: str = "") -> _Finished:
        group = own_process_group()
        group["creationflags"] = group.get("creationflags", 0) | getattr(
            subprocess, "CREATE_NO_WINDOW", 0
        )
        try:
            process = subprocess.Popen(
                [self.binary, *args],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=dict(self.env),
                cwd=str(PROBE_DIR),
                text=True,
                encoding="utf-8",
                errors="replace",
                **group,
            )
        except OSError as exc:
            raise AskError(f"could not start {self.binary}: {exc}") from exc
        try:
            stdout, stderr = process.communicate(stdin, timeout=self.timeout)
        except subprocess.TimeoutExpired as exc:
            raise AskError(f"no answer within {self.timeout:.0f}s") from exc
        finally:
            terminate_tree(process)
        return _Finished(process.returncode, stdout, stderr)


def _model_flag(model: Optional[str]) -> list[str]:
    return ["--model", model] if model else []


def _ask_claude(cli: _Cli, model: Optional[str], prompt: str) -> str:
    done = cli.run(
        "-p",
        "--output-format",
        "json",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--tools",
        "",
        "--settings",
        json.dumps({"disableAllHooks": True}),
        "--system-prompt",
        _SYSTEM_PROMPT,
        "--effort",
        "low",
        *_model_flag(model),
        stdin=prompt,
    )
    for message in done.messages():
        text = message.get("result")
        if message.get("type") != "result" or not isinstance(text, str):
            continue
        # A plan that is used up answers too, with the notice as its text.
        if message.get("is_error"):
            raise AskError(text)
        return text
    raise AskError(done.failure())


def _ask_codex(cli: _Cli, model: Optional[str], prompt: str) -> str:
    return cli.run(
        "exec",
        "--ephemeral",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "-c",
        "features.shell_tool=false",
        "-c",
        'web_search="disabled"',
        "-c",
        'model_reasoning_effort="low"',
        *_model_flag(model),
        "-",
        stdin=f"{_SYSTEM_PROMPT}\n\n{prompt}",
    ).text()


def _ask_pi(cli: _Cli, model: Optional[str], prompt: str) -> str:
    return cli.run(
        "-p",
        "--no-session",
        "--no-tools",
        "--no-skills",
        "--system-prompt",
        _SYSTEM_PROMPT,
        "--thinking",
        "low",
        *_model_flag(model),
        stdin=prompt,
    ).text()


def _ask_antigravity(cli: _Cli, model: Optional[str], prompt: str) -> str:
    from integrations.headless.antigravity.spec import build_command

    _, *args = build_command(
        binary=cli.binary,
        cwd=str(PROBE_DIR),
        model=model,
        print_timeout=f"{int(cli.timeout)}s",
    )
    body = {"content": f"{_SYSTEM_PROMPT}\n\n{prompt}"}
    done = cli.run(*args, stdin=json.dumps({"event": "user", "message": body}) + "\n")
    for message in done.messages():
        result = message.get("result")
        if message.get("event") == "result" and isinstance(result, dict):
            if result.get("error"):
                raise AskError(str(result["error"]))
            return str(result.get("response") or "")
    raise AskError(done.failure())


def _ask_opencode(cli: _Cli, model: Optional[str], prompt: str) -> str:
    done = _Cli(cli.binary, _without_opencode_tools(cli.env), cli.timeout).run(
        "run",
        "--format",
        "json",
        "--title",
        "Vicoa",
        *_model_flag(model),
        stdin=f"{_SYSTEM_PROMPT}\n\n{prompt}",
    )
    said: list[str] = []
    session: Any = None
    for message in done.messages():
        session = message.get("sessionID") or session
        if message.get("type") == "error":
            said.clear()
            break
        part = message.get("part")
        if message.get("type") == "text" and isinstance(part, dict):
            said.append(str(part.get("text") or ""))
    if isinstance(session, str):
        _forget_opencode_session(cli, session)
    if not said:
        raise AskError(done.failure())
    return "\n".join(said)


def _without_opencode_tools(env: Mapping[str, str]) -> dict[str, str]:
    """OpenCode runs its tools without asking unless its configuration says no."""
    variable = "OPENCODE_CONFIG_CONTENT"
    try:
        config = json.loads(env.get(variable) or "{}")
    except ValueError:
        config = {}
    given = config if isinstance(config, dict) else {}
    return {**env, variable: json.dumps({**given, "permission": {"*": "deny"}})}


def _forget_opencode_session(cli: _Cli, session: str) -> None:
    """OpenCode saves every run; this one is not the user's."""
    try:
        done = _Cli(cli.binary, cli.env, 30.0).run("session", "delete", session)
    except AskError as exc:
        logger.info("opencode session %s was not deleted: %s", session, exc)
        return
    if done.code != 0:
        logger.info("opencode session %s: %s", session, done.failure())


_CLIS: Mapping[str, Callable[[_Cli, Optional[str], str], str]] = {
    "claude": _ask_claude,
    "codex": _ask_codex,
    "pi": _ask_pi,
    "omp": _ask_pi,
    "antigravity": _ask_antigravity,
    "opencode": _ask_opencode,
}


def ask(
    agent: str,
    prompt: str,
    *,
    model: Optional[str],
    binary: Optional[str],
    env: Mapping[str, str],
    timeout: float = TIMEOUT_SECONDS,
) -> str:
    """What ``agent`` answers (``AskError`` when it doesn't)."""
    wanted = None if (model or "").strip().lower() in _NO_MODEL else model
    PROBE_DIR.mkdir(parents=True, exist_ok=True)
    asked = _CLIS.get(agent)
    if asked is None:
        text = _ask_over_acp(agent, prompt, wanted, timeout)
    elif binary is None:
        raise AskError(f"{agent} is not installed")
    else:
        text = asked(_Cli(binary, env, timeout), wanted, prompt)
    if not text.strip():
        raise AskError("the answer is empty")
    return text


def _ask_over_acp(agent: str, prompt: str, model: Optional[str], timeout: float) -> str:
    from integrations.headless.acp_client import ACPError
    from vicoa.rpc.provider_ops import provider_ask

    try:
        return provider_ask(
            agent, f"{_SYSTEM_PROMPT}\n\n{prompt}", model=model, timeout=timeout
        )
    except ACPError as exc:
        raise AskError(str(exc)) from exc


class AgentQuestions:
    """The RPC: one question at a time, so they never crowd out the sessions."""

    def __init__(
        self,
        *,
        binary_for: Callable[[str], Optional[str]],
        env_for: Callable[[str, str], Mapping[str, str]],
    ) -> None:
        self._binary_for = binary_for
        self._env_for = env_for
        self._one = threading.Lock()

    def rpc(self, params: Mapping[str, Any]) -> dict[str, Any]:
        agent, prompt, model = (params.get(k) for k in ("agent", "prompt", "model"))
        if not isinstance(agent, str) or not isinstance(prompt, str) or not prompt:
            return {"error": "agent and prompt are required"}
        if not self._one.acquire(blocking=False):
            return {"error": "answering another question", "error_code": BUSY}
        try:
            binary = self._binary_for(agent)
            env = self._env_for(agent, binary) if binary else {}
            text = ask(
                agent,
                prompt,
                model=model if isinstance(model, str) else None,
                binary=binary,
                env=env,
            )
        except AskError as exc:
            logger.info("[daemon] %s did not answer: %s", agent, exc)
            return {"error": str(exc)}
        finally:
            self._one.release()
        return {"text": text}
