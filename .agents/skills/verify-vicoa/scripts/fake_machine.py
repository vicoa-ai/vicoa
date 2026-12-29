"""Fake machines for verify-vicoa, run by fake-machine.sh (see its usage for SPEC):
`usage DIR (SPEC... | --file FILE)` writes DIR/usage.json and the sign-ins it
needs; `daemon` runs the checkout's daemon as the machine in $FAKE_DIR.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import platform
import re
import socket
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable
from uuid import NAMESPACE_URL, uuid5

if TYPE_CHECKING:
    from vicoa.machine_daemon import MachineDaemon

PROVIDERS = ("claude", "codex", "copilot")
VENDOR_URLS = {
    "https://api.anthropic.com/api/oauth/usage": "claude",
    "https://chatgpt.com/backend-api/wham/usage": "codex",
    "https://api.github.com/copilot_internal/user": "copilot",
}
LOOPBACK = {"127.0.0.1", "localhost", "::1"}
SPEC_RE = re.compile(
    r"^(?P<provider>[a-z]+)="
    r"(?:(?P<off>off)|(?P<session>\d+(?:\.\d+)?)(?:/(?P<weekly>\d+(?:\.\d+)?))?"
    r"(?:@(?P<account>[A-Za-z0-9_.-]+))?(?:~(?P<delay>\d+(?:\.\d+)?))?)$"
)
COPILOT_ENTITLEMENT = 300


def fail(message: str) -> None:
    sys.exit(f"fake-machine: {message}")


# --- usage ---------------------------------------------------------------------


def _minutes_for(key: str) -> int:
    # The same account on two machines must report the same reset times, so
    # the offset comes from the account, not from when the machine started.
    return int(hashlib.sha256(key.encode()).hexdigest(), 16) % 60


def _resets(provider: str, account: str) -> tuple[datetime, datetime]:
    now = datetime.now(timezone.utc)
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    offset = timedelta(minutes=_minutes_for(f"{provider}@{account}"))
    session = midnight + timedelta(hours=5 * (now.hour // 5 + 1)) + offset
    weekly = midnight + timedelta(days=7 - now.weekday()) + offset
    return session, weekly


def _number_for(account: str) -> int:
    return int(hashlib.sha256(account.encode()).hexdigest()[:12], 16)


def _next_month(now: datetime) -> datetime:
    first = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return (first + timedelta(days=32)).replace(day=1)


def _body(
    provider: str, session: float, weekly: float | None, account: str
) -> dict[str, Any]:
    session_reset, weekly_reset = _resets(provider, account)
    weekly_pct = round(session / 2, 1) if weekly is None else weekly
    if provider == "claude":
        return {
            "five_hour": {
                "utilization": session,
                "resets_at": session_reset.isoformat(),
            },
            "seven_day": {
                "utilization": weekly_pct,
                "resets_at": weekly_reset.isoformat(),
            },
        }
    if provider == "codex":
        return {
            "plan_type": "plus",
            "rate_limit": {
                "primary_window": {
                    "used_percent": session,
                    "reset_at": int(session_reset.timestamp()),
                    "limit_window_seconds": 5 * 3600,
                },
                "secondary_window": {
                    "used_percent": weekly_pct,
                    "reset_at": int(weekly_reset.timestamp()),
                    "limit_window_seconds": 7 * 24 * 3600,
                },
            },
        }
    if weekly is not None:
        fail("copilot has one monthly quota: give one figure, e.g. copilot=23")
    remaining = 100 - session
    # Copilot quotas reset on the 1st of the month, whatever the account.
    return {
        "login": account,
        "id": _number_for(account),
        "copilot_plan": "individual",
        "quota_reset_date_utc": _next_month(datetime.now(timezone.utc)).isoformat(),
        "quota_snapshots": {
            "premium_interactions": {
                "entitlement": COPILOT_ENTITLEMENT,
                "remaining": round(COPILOT_ENTITLEMENT * remaining / 100),
                "percent_remaining": remaining,
                "unlimited": False,
                "has_quota": True,
            },
            "chat": {
                "entitlement": 0,
                "remaining": 0,
                "unlimited": True,
                "has_quota": True,
            },
        },
    }


def parse_specs(name: str, specs: list[str]) -> dict[str, dict[str, Any]]:
    answers: dict[str, dict[str, Any]] = {}
    for spec in specs:
        match = SPEC_RE.match(spec)
        if not match:
            fail(
                f"bad usage spec {spec!r}: expected PROVIDER=off or PROVIDER=SESSION[/WEEKLY][@ACCOUNT][~SECONDS]"
            )
            continue
        provider = match["provider"]
        if provider not in PROVIDERS:
            fail(f"unknown provider {provider!r} (claude, codex or copilot)")
        account = match["account"] or name
        if match["off"]:
            answers[provider] = {
                "status": 401,
                "body": {"error": "unauthorized"},
                "account": account,
            }
            continue
        weekly = float(match["weekly"]) if match["weekly"] else None
        answers[provider] = {
            "status": 200,
            "body": _body(provider, float(match["session"]), weekly, account),
            "account": account,
            "delay": float(match["delay"] or 0),
        }
    return answers


def _unsigned_jwt(claims: dict[str, Any]) -> str:
    def part(value: dict[str, Any]) -> str:
        return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")

    return f"{part({'alg': 'none'})}.{part(claims)}.fake"


def sign_in_files(provider: str, account: str) -> dict[str, str]:
    """Paths relative to HOME. Claude's and Codex's files carry the ids
    vicoa/rpc/provider_usage.py names the account by."""
    token = f"fake-{provider}-{account}"
    email = f"{account}@example.com"
    if provider == "claude":
        account_uuid = str(uuid5(NAMESPACE_URL, f"fake-claude/{account}"))
        oauth = {
            "accessToken": token,
            "refreshToken": "fake-refresh",
            "expiresAt": 4102444800000,
            "scopes": ["user:inference"],
            "accountUuid": account_uuid,
            "subscriptionType": "max",
            "rateLimitTier": "default_claude_max_5x",
        }
        profile = {"accountUuid": account_uuid, "emailAddress": email}
        return {
            ".claude/.credentials.json": json.dumps({"claudeAiOauth": oauth}),
            ".claude.json": json.dumps({"oauthAccount": profile}),
        }
    if provider == "codex":
        claims = {
            "sub": f"fake-{account}",
            "email": email,
            "https://api.openai.com/auth": {
                "chatgpt_user_id": f"user-fake-{account}",
                "chatgpt_plan_type": "plus",
            },
        }
        tokens = {
            "access_token": token,
            "account_id": f"fake-account-{account}",
            "id_token": _unsigned_jwt(claims),
            "refresh_token": "fake",
        }
        return {
            ".codex/auth.json": json.dumps({"OPENAI_API_KEY": None, "tokens": tokens})
        }
    return {
        ".config/gh/hosts.yml": f"github.com:\n    oauth_token: {token}\n    user: {account}\n"
    }


def replace_sign_ins(home: Path, answers: dict[str, dict[str, Any]]) -> None:
    for provider in PROVIDERS:
        answer = answers.get(provider)
        files = sign_in_files(provider, answer["account"] if answer else "")
        for relative, content in files.items():
            path = home / relative
            if answer is None:
                path.unlink(missing_ok=True)
                continue
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content)


def cmd_usage(args: list[str]) -> None:
    if len(args) < 2:
        fail("usage: fake_machine.py usage DIR (SPEC... | --file FILE)")
    directory = Path(args[0])
    if args[1] == "--file":
        if len(args) != 3:
            fail("usage: fake_machine.py usage DIR --file FILE")
        answers = json.loads(Path(args[2]).read_text())
        for provider, answer in answers.items():
            if provider not in PROVIDERS:
                fail(f"unknown provider {provider!r} in {args[2]}")
            answer.setdefault("account", directory.name)
    else:
        answers = parse_specs(directory.name, args[1:])
    replace_sign_ins(directory / "home", answers)
    target = directory / "usage.json"
    staged = directory / "usage.json.tmp"
    staged.write_text(json.dumps(answers, indent=1))
    staged.replace(target)


# --- daemon ----------------------------------------------------------------------


def replace(owner: object, name: str, value: object) -> None:
    """A patch that silently missed would run the real lookup on this Mac."""
    if not hasattr(owner, name):
        label = getattr(owner, "__name__", repr(owner))
        fail(
            f"{label}.{name} no longer exists; update fake_machine.py to match the daemon"
        )
    setattr(owner, name, value)


def keep_traffic_local() -> None:
    real_getaddrinfo = socket.getaddrinfo
    real_connect = socket.socket.connect

    def getaddrinfo(host: Any, *args: Any, **kwargs: Any) -> Any:
        text = host.decode() if isinstance(host, bytes) else host
        if text is not None and text not in LOOPBACK:
            raise socket.gaierror(
                f"fake machine: lookup of {text} refused, nothing leaves this Mac"
            )
        return real_getaddrinfo(host, *args, **kwargs)

    def connect(self: socket.socket, address: Any) -> None:
        if isinstance(address, tuple) and address[0] not in LOOPBACK:
            raise ConnectionRefusedError(
                f"fake machine: connection to {address[0]} refused"
            )
        real_connect(self, address)

    socket.getaddrinfo = getaddrinfo
    replace(socket.socket, "connect", connect)


def release_feeds() -> dict[str, str]:
    try:
        from vicoa.rpc.agent_updates import UPDATERS
    except ImportError:  # a daemon from before versions were reported
        return {}
    return {
        f"https://registry.npmjs.org/{updater.npm_package}/latest": agent
        for agent, updater in UPDATERS.items()
    }


def answer_vendors(directory: Path) -> None:
    import requests

    real_get = requests.get
    feeds = release_feeds()
    log = directory / "vendor.log"

    def get(url: Any, *args: Any, **kwargs: Any) -> Any:
        feed = feeds.get(str(url))
        latest = directory / "bin" / f"{feed}.latest"
        if feed is not None and latest.exists():
            release = requests.models.Response()
            release.status_code = 200
            release._content = json.dumps({"version": latest.read_text()}).encode()
            return release
        provider = VENDOR_URLS.get(str(url))
        if provider is None:
            return real_get(url, *args, **kwargs)
        answer = json.loads((directory / "usage.json").read_text()).get(provider)
        headers = kwargs.get("headers") or {}
        token = str(headers.get("Authorization", "")).split(" ")[-1]
        status = answer["status"] if answer else 401
        with log.open("a") as handle:
            handle.write(
                json.dumps(
                    {
                        "t": time.time(),
                        "provider": provider,
                        "status": status,
                        "token": token,
                    }
                )
                + "\n"
            )
        delay = answer.get("delay", 0) if answer else 0
        timeout = kwargs.get("timeout")
        if isinstance(timeout, (int, float)) and delay > timeout:
            time.sleep(timeout)
            raise requests.Timeout(f"fake machine: {provider} answers after {delay}s")
        time.sleep(delay)
        response = requests.models.Response()
        response.url = str(url)
        response.status_code = status
        response.headers["Content-Type"] = "application/json"
        response._content = json.dumps(answer["body"] if answer else {}).encode()
        return response

    requests.get = get


def log_usage_requests(directory: Path, daemon: type[MachineDaemon]) -> None:
    real_handle = daemon._handle_rpc_request
    log = directory / "requests.log"

    def handle(self: MachineDaemon, frame: dict[str, Any]) -> dict[str, Any]:
        method = str(frame.get("method"))
        if "usage" in method:
            provider = (frame.get("params") or {}).get("provider")
            entry = {"t": time.time(), "method": method, "provider": provider}
            with log.open("a") as out:
                out.write(json.dumps(entry) + "\n")
        return real_handle(self, frame)

    replace(daemon, "_handle_rpc_request", handle)


def cmd_daemon() -> None:
    directory = Path(os.environ["FAKE_DIR"])
    name = directory.name
    agents = {a for a in os.environ.get("FAKE_AGENTS", "").split(",") if a}
    dropped = {c for c in os.environ.get("FAKE_DROP_CAPS", "").split(",") if c}
    stubs = directory / "bin"

    keep_traffic_local()
    answer_vendors(directory)
    platform.node = lambda: name

    import integrations.headless.claude_usage_fetcher as claude_usage
    import vicoa.machine_daemon as daemon_module
    import vicoa.machine_fingerprint as fingerprint
    import vicoa.rpc.provider_usage as provider_usage
    from vicoa.machine_daemon import MachineDaemon

    def stub_for(agent: str) -> str | None:
        stub = stubs / agent
        return str(stub) if stub.exists() else None

    # This Mac's own sign-ins: the Keychain item and `gh auth token` (which
    # also looks in Homebrew's bin when PATH has no gh).
    replace(claude_usage, "_read_keychain", lambda _account: None)
    replace(provider_usage, "_gh_auth_token", lambda: None)
    replace(fingerprint, "detect_hardware_id", lambda: f"fake-machine-{name}")
    # Each fake has its own HOME and state file; without this the process scan
    # would see the other fakes on the same server and refuse to start.
    replace(daemon_module, "_scan_process_list_for_daemons", lambda *_a, **_k: {})
    replace(daemon_module, "_find_cli_in_common_locations", stub_for)
    replace(MachineDaemon, "_find_cli", lambda _self, agent: stub_for(agent))
    # Claude's is the build inside the SDK, a real one: asked to sign in, it
    # would open a page in this Mac's browser.
    replace(
        MachineDaemon, "_model_listing_binary", lambda _self, agent: stub_for(agent)
    )
    replace(
        MachineDaemon,
        "_check_agent_installation",
        lambda _self, agent: None
        if stub_for(agent)
        else f"{agent} is not installed on fake machine {name}",
    )
    log_usage_requests(directory, MachineDaemon)
    if dropped:
        real_capabilities: Callable[[MachineDaemon], list[str]] = (
            MachineDaemon._capabilities
        )
        replace(
            MachineDaemon,
            "_capabilities",
            lambda self: [c for c in real_capabilities(self) if c not in dropped],
        )

    from vicoa.cli import main

    sys.argv = [
        "vicoa",
        "daemon",
        "--base-url",
        os.environ["FAKE_BASE_URL"],
        "--auth-url",
        os.environ["FAKE_AUTH_URL"],
    ]
    local_port = os.environ.get("FAKE_LOCAL_PORT")
    if local_port:
        sys.argv += ["--local-listener", "--local-port", local_port]
    print(
        f"fake machine {name}: pid {os.getpid()}, agents {sorted(agents)}", flush=True
    )
    main()


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command == "usage":
        cmd_usage(sys.argv[2:])
    elif command == "daemon":
        cmd_daemon()
    else:
        fail("usage: fake_machine.py usage DIR SPEC... | fake_machine.py daemon")
