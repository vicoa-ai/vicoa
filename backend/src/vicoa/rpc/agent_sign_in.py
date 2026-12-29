"""Signing a coding agent in from the app, by running its own sign-in here.

The agent's CLI does the signing in and keeps the credentials. Vicoa passes its
link to the user and, when the page ends on a code, passes the code back. None
of it needs a terminal, so it works on Windows too.

There are two ways through, picked by ``browser``:

* on this machine: a browser opens here and the page reports back to the CLI by
  itself;
* anywhere else: the user opens the link where they are, and brings back a code
  (Claude Code, Antigravity) or types one in there (Codex).

Claude Code does both at once.
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import threading
import time
import uuid
from collections.abc import Callable, Iterable, Iterator, Mapping
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Literal, Optional

from integrations.headless.antigravity import CATALOG_ID as ANTIGRAVITY
from integrations.headless.model_discovery import JsonLineProcess, ProbeError
from vicoa.rpc.agent_updates import cli_env
from vicoa.rpc.worktree_setup import strip_ansi, terminate_tree

logger = logging.getLogger(__name__)

SIGN_IN_AGENTS = ("claude", "codex", ANTIGRAVITY)

#: How long Codex's one-time code lasts.
SIGN_IN_TIMEOUT_SECONDS = 15 * 60.0
STATUS_TIMEOUT_SECONDS = 10.0
STATUS_KEPT_SECONDS = 30.0
RPC_WAIT_SECONDS = 10.0
#: A CLI that takes a code, or gives up on it, says so and then exits; one that
#: asks again stays.
_EXIT_GRACE_SECONDS = 1.5
_OUTPUT_LINES = 20

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

#: Only a finished one: the output arrives in pieces.
_URL_RE = re.compile(r"https://\S+(?=\s)")

_PROMPT_RE = re.compile(r"^\s*paste [^>:]*[>:]?", re.IGNORECASE)

Phase = Literal["starting", "waiting", "done", "failed"]


def _said(text: str) -> list[str]:
    """The CLI's lines without its prompt, which has no line end: the answer to a
    code can follow it directly."""
    lines = (_PROMPT_RE.sub("", line).strip() for line in text.splitlines())
    return [line for line in lines if line]


@dataclass
class _SignIn:
    agent: str
    #: The user brings back a code from the page.
    takes_code: bool = False
    #: The CLI opens the page on this machine itself.
    opens_page: bool = False
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    phase: Phase = "starting"
    url: Optional[str] = None
    #: The user types this one into the page.
    user_code: Optional[str] = None
    error: Optional[str] = None
    output: str = ""
    output_length_at_code: int = 0
    process: Optional[subprocess.Popen[bytes]] = None
    child: Optional[JsonLineProcess] = None
    changed: threading.Condition = field(default_factory=threading.Condition)

    @property
    def running(self) -> bool:
        return self.phase in ("starting", "waiting")

    def update(self, **values: Any) -> None:
        with self.changed:
            if not self.running:
                return
            for name, value in values.items():
                setattr(self, name, value)
            self.changed.notify_all()

    def wait_for(self, ready: Callable[[], bool], seconds: float) -> bool:
        with self.changed:
            return self.changed.wait_for(ready, seconds)

    def stop(self, reason: str = "The sign-in was stopped.") -> None:
        self.update(phase="failed", error=reason)
        if self.process is not None:
            terminate_tree(self.process)
        if self.child is not None:
            self.child.close()

    def to_dict(self) -> dict[str, Any]:
        wire: dict[str, Any] = {
            "id": self.id,
            "phase": self.phase,
            "takes_code": self.takes_code,
            "opens_page": self.opens_page,
        }
        for key in ("url", "user_code", "error"):
            value = getattr(self, key)
            if value:
                wire[key] = value
        if self.url is None:
            wire["output"] = "\n".join(_said(self.output)[-_OUTPUT_LINES:])
        return wire


class AgentSignIns:
    """Thread-safe. One sign-in per agent: starting another ends the first."""

    def __init__(
        self,
        *,
        binary_for: Callable[[str], Optional[str]],
        env_for: Callable[[str, str], Mapping[str, str]],
        on_signed_in: Callable[[str], None],
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._binary_for = binary_for
        self._env_for = env_for
        self._on_signed_in = on_signed_in
        self._clock = clock
        self._lock = threading.Lock()
        self._sign_ins: dict[str, _SignIn] = {}
        self._signed_in: dict[str, tuple[float, Optional[bool]]] = {}

    # -- Signing in ----------------------------------------------------------

    def start(self, agent: str, *, browser: bool) -> dict[str, Any]:
        binary = self._binary_for(agent) if agent in SIGN_IN_AGENTS else None
        if binary is None:
            return {"error": f"Vicoa can't sign in to {agent} on this machine."}
        env = cli_env(self._env_for(agent, binary), binary)
        if agent == "codex":
            sign_in = _SignIn(agent)
            target, args = self._run_codex, (sign_in, binary, env, browser)
        elif agent == "claude":
            sign_in = _SignIn(agent, takes_code=True, opens_page=True)
            command = [binary, "auth", "login"]
            target, args = self._run_cli, (sign_in, command, env)
        else:
            sign_in = _SignIn(agent, takes_code=not browser, opens_page=browser)
            command = [binary, "login", *([] if browser else ["--no-browser"])]
            target, args = self._run_cli, (sign_in, command, env)
        with self._lock:
            previous = self._sign_ins.get(agent)
            self._sign_ins[agent] = sign_in
        if previous is not None and previous.running:
            previous.stop()
        threading.Thread(
            target=target, args=args, name=f"vicoa-sign-in-{agent}", daemon=True
        ).start()
        sign_in.wait_for(lambda: sign_in.phase != "starting", RPC_WAIT_SECONDS)
        return sign_in.to_dict()

    def status(self, sign_in_id: str) -> dict[str, Any]:
        sign_in = self._find(sign_in_id)
        return sign_in.to_dict() if sign_in else _GONE

    def submit_code(self, sign_in_id: str, code: str) -> dict[str, Any]:
        """``refused`` is the CLI's reason when it asks for the code again."""
        sign_in = self._find(sign_in_id)
        if sign_in is None:
            return _GONE
        code = "".join(code.split())
        process = sign_in.process
        if (
            not sign_in.running
            or not sign_in.takes_code
            or not code
            or process is None
            or process.stdin is None
        ):
            return sign_in.to_dict()
        with sign_in.changed:
            sign_in.output_length_at_code = len(sign_in.output)
        try:
            process.stdin.write(f"{code}\n".encode())
            process.stdin.flush()
        except OSError:
            # It is exiting, and the reader is about to say why.
            sign_in.wait_for(lambda: not sign_in.running, RPC_WAIT_SECONDS)
            return sign_in.to_dict()

        def answer() -> list[str]:
            return _said(sign_in.output[sign_in.output_length_at_code :])

        sign_in.wait_for(
            lambda: not sign_in.running or bool(answer()), RPC_WAIT_SECONDS
        )
        sign_in.wait_for(lambda: not sign_in.running, _EXIT_GRACE_SECONDS)
        wire = sign_in.to_dict()
        if sign_in.running and answer():
            wire["refused"] = answer()[-1]
        return wire

    def cancel(self, sign_in_id: str) -> dict[str, Any]:
        sign_in = self._find(sign_in_id)
        if sign_in is not None and sign_in.running:
            sign_in.stop()
        return {"ok": True}

    def _find(self, sign_in_id: str) -> Optional[_SignIn]:
        with self._lock:
            return next(
                (s for s in self._sign_ins.values() if s.id == sign_in_id), None
            )

    def _finish(self, sign_in: _SignIn, error: Optional[str]) -> None:
        if not sign_in.running:
            return
        logger.info(
            "[daemon] %s sign-in %s", sign_in.agent, "failed" if error else "done"
        )
        if error:
            sign_in.update(phase="failed", error=error)
            return
        self._signed_in.pop(sign_in.agent, None)
        sign_in.update(phase="done")
        self._on_signed_in(sign_in.agent)

    def _run_cli(
        self, sign_in: _SignIn, command: list[str], env: Mapping[str, str]
    ) -> None:
        try:
            process = subprocess.Popen(
                command,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                env=dict(env),
                creationflags=_NO_WINDOW,
                # `terminate_tree` kills the whole process group, which would
                # otherwise be the daemon's.
                start_new_session=os.name != "nt",
            )
        except OSError as exc:
            self._finish(sign_in, str(exc))
            return
        sign_in.process = process
        if not sign_in.running:  # stopped before there was a process to stop
            terminate_tree(process)
        timer = threading.Timer(
            SIGN_IN_TIMEOUT_SECONDS, sign_in.stop, ["The sign-in took too long."]
        )
        timer.daemon = True
        timer.start()
        raw = b""
        try:
            for chunk in _chunks(process):
                raw += chunk
                output = strip_ansi(raw.decode("utf-8", "replace"))
                sign_in.update(output=output)
                url = _URL_RE.search(output) if sign_in.url is None else None
                if url:
                    sign_in.update(url=url.group(0), phase="waiting")
            code = process.wait()
        finally:
            timer.cancel()
        if code == 0:
            self._finish(sign_in, None)
            return
        said = _said(sign_in.output)
        self._finish(sign_in, said[-1] if said else f"It exited with code {code}.")

    def _run_codex(
        self, sign_in: _SignIn, binary: str, env: Mapping[str, str], browser: bool
    ) -> None:
        try:
            with _codex(binary, env, SIGN_IN_TIMEOUT_SECONDS) as (child, ask):
                sign_in.child = child
                if not sign_in.running:
                    return
                started = ask(
                    "account/login/start",
                    {"type": "chatgpt" if browser else "chatgptDeviceCode"},
                )
                sign_in.update(
                    url=started.get("authUrl") or started.get("verificationUrl"),
                    user_code=started.get("userCode"),
                    phase="waiting",
                )
                done = (
                    child.wait_for(
                        lambda m: m.get("method") == "account/login/completed"
                    ).get("params")
                    or {}
                )
        except ProbeError as exc:
            self._finish(sign_in, f"Codex {exc}.")
            return
        failed = None if done.get("success") else done.get("error") or "Codex refused."
        self._finish(sign_in, failed)

    # -- Signed in or not ----------------------------------------------------

    def signed_in_many(self, agents: Iterable[str]) -> dict[str, bool]:
        """A sign-in that has expired still counts: only using it would tell."""
        wanted = [agent for agent in agents if agent in SIGN_IN_AGENTS]
        if not wanted:
            return {}
        with ThreadPoolExecutor(
            max_workers=len(wanted), thread_name_prefix="vicoa-signed-in"
        ) as pool:
            answers = zip(wanted, pool.map(self._is_signed_in, wanted))
            return {agent: answer for agent, answer in answers if answer is not None}

    def _is_signed_in(self, agent: str) -> Optional[bool]:
        known = self._signed_in.get(agent)
        if known is not None and self._clock() - known[0] < STATUS_KEPT_SECONDS:
            return known[1]
        binary = self._binary_for(agent)
        if binary is None:
            return None
        env = cli_env(self._env_for(agent, binary), binary)
        try:
            answer = _ASK[agent](binary, env)
        except (OSError, ValueError, subprocess.SubprocessError, ProbeError) as exc:
            logger.info("[daemon] can't tell if %s is signed in: %s", agent, exc)
            answer = None
        self._signed_in[agent] = (self._clock(), answer)
        return answer


_GONE: dict[str, Any] = {"error": "That sign-in is over. Start it again."}


def _chunks(process: subprocess.Popen[bytes]) -> Iterator[bytes]:
    """Output as it comes: a prompt has no line end to wait for."""
    assert process.stdout is not None
    fd = process.stdout.fileno()
    while chunk := os.read(fd, 4096):
        yield chunk


@contextmanager
def _codex(
    binary: str, env: Mapping[str, str], timeout: float
) -> Iterator[tuple[JsonLineProcess, Callable[..., dict[str, Any]]]]:
    with JsonLineProcess(
        [binary, "app-server"],
        env=env,
        cwd=None,
        timeout=timeout,
        creationflags=_NO_WINDOW,
    ) as child:

        def ask(method: str, params: dict[str, Any]) -> dict[str, Any]:
            child.send({"id": method, "method": method, "params": params})
            reply = child.wait_for(lambda m: m.get("id") == method)
            error = reply.get("error")
            if error:
                message = error.get("message") if isinstance(error, dict) else error
                raise ProbeError(f"refused: {message}")
            return reply.get("result") or {}

        ask("initialize", {"clientInfo": {"name": "vicoa", "version": "0"}})
        child.send({"method": "initialized"})
        yield child, ask


def _ask_cli(command: list[str], env: Mapping[str, str]) -> tuple[int, str]:
    result = subprocess.run(
        command,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=STATUS_TIMEOUT_SECONDS,
        env=dict(env),
        check=False,
        creationflags=_NO_WINDOW,
    )
    return result.returncode, result.stdout + result.stderr


def _claude_signed_in(binary: str, env: Mapping[str, str]) -> Optional[bool]:
    _code, output = _ask_cli([binary, "auth", "status", "--json"], env)
    status = json.loads(output)
    answer = status.get("loggedIn") if isinstance(status, dict) else None
    return answer if isinstance(answer, bool) else None


def _codex_signed_in(binary: str, env: Mapping[str, str]) -> Optional[bool]:
    with _codex(binary, env, STATUS_TIMEOUT_SECONDS) as (_child, ask):
        account = ask("account/read", {})
    return account.get("account") is not None or not account.get(
        "requiresOpenaiAuth", True
    )


def _antigravity_signed_in(binary: str, env: Mapping[str, str]) -> Optional[bool]:
    code, output = _ask_cli([binary, "login", "--status"], env)
    if code == 0:
        return True
    return False if "not signed in" in output.lower() else None


_ASK: Mapping[str, Callable[[str, Mapping[str, str]], Optional[bool]]] = {
    "claude": _claude_signed_in,
    "codex": _codex_signed_in,
    ANTIGRAVITY: _antigravity_signed_in,
}
