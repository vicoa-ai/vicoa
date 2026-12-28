"""Vicoa Main Entry Point

This is the main entry point for the vicoa command that supports:
- Default (no subcommand): Claude chat integration
- mcp: MCP stdio server
"""

import argparse
import sys
import subprocess
import json
import os
import platform
import shutil
from pathlib import Path
import webbrowser
import urllib.parse
from http.server import HTTPServer, BaseHTTPRequestHandler
import secrets
import shlex
import requests
import time
import threading
from typing import Optional
from .machine_daemon import (
    DaemonStartResult,
    machine_limit_message,
    ensure_background_daemon_running,
    find_running_daemon_pid,
    migrate_legacy_flat_state,
    run_daemon,
    stop_background_daemon,
)
from .machine_state import read_daemon_entry, wait_for_machine_id
from . import credentials_state
from .constants import DEFAULT_API_URL, DEFAULT_AUTH_URL
from .file_sync import sync_project_files
from .utils import get_project_path
from .commands.automation import add_automation_subparser, run_automation_command
from .commands.plugin import add_plugin_subparser, run_plugin_command
from .commands.provider import add_provider_subparser, run_provider_command
from .commands.worktree import add_worktree_subparser, run_worktree_command
from .commands.instance import run_session_command
from .commands.ls import cmd_ls as _cmd_ls
from .commands.stop import cmd_stop
from .commands.agent import run_agent_command
from .commands.label import run_label_command
from .commands.project import run_project_command
from .commands.task import TASK_PRIORITIES, TASK_STATUSES, run_task_command


AGENT_CHOICES = ["claude", "amp", "codex", "opencode"]

# Agents served by the generic ACP module (integrations/headless/generic_acp).
# Headless/daemon mode only — there is no TUI wrapper for these.
GENERIC_ACP_AGENT_CHOICES = ["cursor", "gemini", "copilot", "kimi", "hermes"]
# Native-RPC Pi family (integrations/headless/pi_family/). Not ACP — one
# wrapper, two agents, selected with `--agent`.
PI_FAMILY_AGENT_CHOICES = ["omp", "pi"]
# Antigravity CLI (integrations/headless/antigravity/): driven over agy's
# stream-json stdio, neither ACP nor an SDK.
ANTIGRAVITY_AGENT_CHOICES = ["antigravity"]

AGENT_CHOICES.extend(GENERIC_ACP_AGENT_CHOICES)
AGENT_CHOICES.extend(PI_FAMILY_AGENT_CHOICES)
AGENT_CHOICES.extend(ANTIGRAVITY_AGENT_CHOICES)


def _user_added_agents() -> list[str]:
    from integrations.headless.generic_acp import effective_acp_agents

    return sorted(set(effective_acp_agents()) - set(AGENT_CHOICES))


def _headless_agent(value: str) -> str:
    """An argparse ``type``, not ``choices``, so only the ``headless`` subcommand
    reads the user's agents from the config."""
    known = [*AGENT_CHOICES, *_user_added_agents()]
    if value not in known:
        raise argparse.ArgumentTypeError(
            f"invalid choice: {value!r} (choose from {', '.join(known)})"
        )
    return value


def _runs_on_generic_acp(agent_type: str) -> bool:
    return agent_type in GENERIC_ACP_AGENT_CHOICES or agent_type in _user_added_agents()


def sync_project_files_async(api_key: str, base_url: str, project_path: str) -> None:
    """Run project file sync in background so startup is not blocked."""

    thread = threading.Thread(
        target=sync_project_files,
        args=(api_key, base_url, project_path),
        daemon=True,
        name="vicoa-file-sync",
    )
    thread.start()


def sync_user_commands_async(api_key: str, base_url: str, agent_type: str) -> None:
    """Run the slash-command/skill upload in the background.

    It only refreshes the server's copy of the index, which the dashboard reads
    when it cannot ask the machine directly (offline machine, automation
    editor); the composer asks the daemon live. As a blocking call it sat in
    front of every headless session start, and its client retries for up to
    30s per attempt when the server is slow.
    """
    thread = threading.Thread(
        target=sync_user_commands,
        args=(api_key, base_url, agent_type),
        daemon=True,
        name="vicoa-command-sync",
    )
    thread.start()


def run_python_module(module_path, args_list, env_vars=None):
    """Run a Python module either as subprocess (normal) or direct import (frozen).

    Args:
        module_path: Full module path (e.g., "integrations.cli_wrappers.claude_code")
        args_list: List of command-line arguments to pass
        env_vars: Optional dict of environment variables to set
    """
    if getattr(sys, "frozen", False):
        # Frozen mode: import and run directly
        import importlib

        # Resolve main() by trying the module itself first, then its __main__
        # submodule (for packages whose entry point lives in __main__.py).
        # Capture the import error from the primary candidate so we can surface
        # real failures (e.g. a missing dependency in the bundle) instead of
        # masking them as "no main() function".
        main_func = None
        primary_error: Optional[BaseException] = None

        try:
            mod = importlib.import_module(module_path)
            main_func = getattr(mod, "main", None)
        except ImportError as exc:
            primary_error = exc

        if main_func is None and primary_error is None:
            try:
                submod = importlib.import_module(f"{module_path}.__main__")
                main_func = getattr(submod, "main", None)
            except ImportError:
                # Module imported fine but has no __main__ submodule; we'll
                # fall through to the AttributeError below.
                pass

        if main_func is None:
            if primary_error is not None:
                raise ImportError(
                    f"Failed to import {module_path} in frozen build: {primary_error}"
                ) from primary_error
            raise AttributeError(f"Module {module_path} has no main() function")

        # args_list[0] is the program name (sys.argv[0]); rest are real args
        original_argv = sys.argv
        original_env = {}
        sys.argv = args_list

        if env_vars:
            for key, value in env_vars.items():
                original_env[key] = os.environ.get(key)
                os.environ[key] = value

        try:
            exit_code = main_func()
            if exit_code and exit_code != 0:
                sys.exit(exit_code)
        finally:
            sys.argv = original_argv
            for key, orig_value in original_env.items():
                if orig_value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = orig_value
    else:
        # Normal Python: spawn subprocess.
        # args_list[0] is the program-name slot (sys.argv[0] equivalent) used in
        # frozen mode; skip it here because the subprocess already has a real argv[0].
        real_args = args_list[1:] if args_list else []
        cmd = [sys.executable, "-m", module_path] + real_args
        result = subprocess.run(cmd, env=env_vars)
        if result.returncode != 0:
            sys.exit(result.returncode)


def get_current_version():
    """Get the current installed version of vicoa"""
    try:
        from vicoa import __version__

        return __version__
    except Exception:
        return "unknown"


def _parse_version(version: str) -> tuple[int, ...]:
    """Parse the numeric release portion of a version into a comparable tuple.

    Handles plain semver (``1.5.4``) and trims any pre-release/build suffix
    (``1.5.4-darwin-arm64`` -> ``(1, 5, 4)``). Returns an empty tuple when the
    string has no leading numeric components so callers can detect failure.
    """
    release = version.strip().lstrip("v").split("-", 1)[0].split("+", 1)[0]
    parts: list[int] = []
    for piece in release.split("."):
        if not piece.isdigit():
            break
        parts.append(int(piece))
    return tuple(parts)


def check_for_updates():
    """Check the npm registry for a newer version of vicoa.

    Vicoa is distributed via the ``@vicoa/cli`` npm package, so we compare
    against the npm ``latest`` dist-tag rather than PyPI.

    Banner output goes to stderr so it never pollutes structured stdout
    (e.g. ``vicoa ls --json | jq …`` was breaking on the leading banner).
    """
    try:
        # The scoped package's slash must be percent-encoded for the
        # single-version registry endpoint.
        response = requests.get(
            "https://registry.npmjs.org/@vicoa%2Fcli/latest", timeout=2
        )
        latest_version = response.json()["version"]
        current_version = get_current_version()

        latest_parsed = _parse_version(latest_version)
        current_parsed = _parse_version(current_version)

        # Only nudge when the registry version is strictly newer — never on a
        # downgrade or an unparseable/dev version.
        if (
            current_version != "unknown"
            and latest_parsed
            and current_parsed
            and latest_parsed > current_parsed
        ):
            print(
                f"\n✨ New version available: {current_version} → {latest_version}",
                file=sys.stderr,
            )
            print("   Run: npm install -g @vicoa/cli@latest", file=sys.stderr)
            print("   Keep vicoa up-to-date for the best experience\n", file=sys.stderr)
    except Exception:
        pass


def get_credentials_path():
    """Get the path to the credentials file"""
    config_dir = Path.home() / ".vicoa"
    return config_dir / "credentials.json"


def get_user_config_path():
    """Get the path to the user config file (for non-secret settings)."""
    config_dir = Path.home() / ".vicoa"
    return config_dir / "config.json"


def load_user_config() -> dict:
    """Load user config from ~/.vicoa/config.json if present."""
    path = get_user_config_path()
    if not path.exists():
        return {}
    try:
        with open(path, "r") as f:
            data = json.load(f)
            if isinstance(data, dict):
                return data
            return {}
    except Exception:
        return {}


def save_user_config(new_data: dict):
    """Persist user config to ~/.vicoa/config.json, merging with existing."""
    path = get_user_config_path()
    path.parent.mkdir(mode=0o700, exist_ok=True)
    existing = load_user_config()
    existing.update(new_data)
    with open(path, "w") as f:
        json.dump(existing, f, indent=2)
    try:
        os.chmod(path, 0o600)
    except Exception:
        pass


def load_stored_api_key(base_url: str | None = None):
    """Load the stored API key for ``base_url`` (the deployment/profile).

    Delegates to :mod:`vicoa.credentials_state`, which keeps one key per
    normalized base URL and transparently migrates the legacy single-key file.
    A ``None`` base_url resolves the default deployment's entry.
    """
    return credentials_state.load_api_key(base_url)


def save_api_key(api_key, base_url: str | None = None):
    """Save the API key as the credential for ``base_url``.

    Keyed by the agent-server base URL the daemon authenticates against (not the
    auth URL where the key is minted), so a self-host login never clobbers the
    cloud token.
    """
    credentials_state.save_api_key(base_url, api_key)


class AuthHTTPServer(HTTPServer):
    """Custom HTTP server with attributes for authentication"""

    api_key: Optional[str]
    state: Optional[str]

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.api_key = None
        self.state = None


class AuthCallbackHandler(BaseHTTPRequestHandler):
    """HTTP handler for the OAuth callback"""

    def log_message(self, format, *args):
        # Suppress default logging
        pass

    def do_GET(self):
        # Parse query parameters
        if "?" in self.path:
            query_string = self.path.split("?", 1)[1]
            params = urllib.parse.parse_qs(query_string)

            # Verify state parameter
            server: AuthHTTPServer = self.server  # pyright: ignore[reportAssignmentType]
            if "state" in params and params["state"][0] == server.state:
                if "api_key" in params:
                    api_key = params["api_key"][0]
                    # Store the API key in the server instance
                    server.api_key = api_key
                    print("\n✓ Vicoa CLI connected!")

                    # Send success response with nice styling
                    self.send_response(200)
                    self.send_header("Content-type", "text/html")
                    self.end_headers()
                    success_page = b"""
                    <html>
                    <head>
                        <title>Vicoa CLI - Connected</title>
                        <meta http-equiv="refresh" content="1;url=__VICOA_DASHBOARD_URL__">
                        <style>
                            body {
                                margin: 0;
                                padding: 0;
                                min-height: 100vh;
                                background: linear-gradient(135deg, #1a1618 0%, #2a1f3d 100%);
                                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
                                display: flex;
                                align-items: center;
                                justify-content: center;
                                color: #fef3c7;
                            }
                            .card {
                                background: rgba(26, 22, 24, 0.8);
                                border: 1px solid rgba(245, 158, 11, 0.2);
                                border-radius: 12px;
                                padding: 48px;
                                text-align: center;
                                box-shadow: 0 20px 40px rgba(0, 0, 0, 0.3),
                                           0 0 60px rgba(245, 158, 11, 0.1);
                                max-width: 400px;
                                animation: fadeIn 0.5s ease-out;
                            }
                            @keyframes fadeIn {
                                from { opacity: 0; transform: translateY(20px); }
                                to { opacity: 1; transform: translateY(0); }
                            }
                            .icon {
                                width: 64px;
                                height: 64px;
                                margin: 0 auto 24px;
                                background: rgba(134, 239, 172, 0.2);
                                border-radius: 50%;
                                display: flex;
                                align-items: center;
                                justify-content: center;
                                animation: scaleIn 0.5s ease-out 0.2s both;
                            }
                            @keyframes scaleIn {
                                from { transform: scale(0); }
                                to { transform: scale(1); }
                            }
                            .checkmark {
                                width: 32px;
                                height: 32px;
                                stroke: #86efac;
                                stroke-width: 3;
                                fill: none;
                                stroke-dasharray: 100;
                                stroke-dashoffset: 100;
                                animation: draw 0.5s ease-out 0.5s forwards;
                            }
                            @keyframes draw {
                                to { stroke-dashoffset: 0; }
                            }
                            h1 {
                                margin: 0 0 16px;
                                font-size: 24px;
                                font-weight: 600;
                                color: #86efac;
                            }
                            p {
                                margin: 0;
                                opacity: 0.8;
                                line-height: 1.5;
                            }
                            .close-hint {
                                margin-top: 24px;
                                font-size: 14px;
                                opacity: 0.6;
                            }
                        </style>
                    </head>
                    <body>
                        <div class="card">
                            <div class="icon">
                                <svg class="checkmark" viewBox="0 0 24 24">
                                    <path d="M20 6L9 17l-5-5" />
                                </svg>
                            </div>
                            <h1>Vicoa CLI Connected</h1>
                            <p>You can now securely remote control your coding agents from your phone.</p>
                            <p class="close-hint">Opening your dashboard in a moment...</p>
                            <p style="margin-top: 20px; font-size: 12px;">
                                If you are not redirected automatically,
                                <a href="__VICOA_DASHBOARD_URL__" style="color: #86efac;">click here</a>.
                            </p>
                        </div>
                        <script>
                            setTimeout(() => {
                                window.location.href = '__VICOA_DASHBOARD_URL__';
                            }, 500);
                        </script>
                    </body>
                    </html>
                    """
                    # Self-hosted installs set VICOA_AUTH_URL, so the
                    # post-login redirect follows their own dashboard.
                    self.wfile.write(
                        success_page.replace(
                            b"__VICOA_DASHBOARD_URL__",
                            f"{DEFAULT_AUTH_URL}/dashboard".encode(),
                        )
                    )
                    # Give the browser time to receive the response
                    self.wfile.flush()
                    return
            else:
                # Invalid or missing state parameter
                self.send_response(403)
                self.send_header("Content-type", "text/html")
                self.end_headers()
                self.wfile.write(b"""
                <html>
                <head><title>Vicoa CLI - Authentication Failed</title></head>
                <body style="font-family: sans-serif; text-align: center; padding: 50px;">
                    <h1>Authentication Failed</h1>
                    <p>Invalid authentication state. Please try again.</p>
                </body>
                </html>
                """)
                return

        # Send error response
        self.send_response(400)
        self.send_header("Content-type", "text/html")
        self.end_headers()
        self.wfile.write(b"""
        <html>
        <head><title>Vicoa CLI - Authentication Failed</title></head>
        <body style="font-family: sans-serif; text-align: center; padding: 50px;">
            <h1>Authentication Failed</h1>
            <p>No API key was received. Please try again.</p>
        </body>
        </html>
        """)


# Real graphical browsers we're willing to auto-launch on Linux/BSD, roughly by
# popularity. We deliberately do NOT include xdg-open / x-www-browser / gio /
# gnome-open here: on a headless server those delegate to a console browser
# (w3m/links/lynx) that blocks on the TTY — the exact failure we're avoiding.
_LINUX_GUI_BROWSERS = (
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "firefox",
    "firefox-esr",
    "brave-browser",
    "microsoft-edge",
    "microsoft-edge-stable",
    "opera",
    "vivaldi",
    "vivaldi-stable",
)


def _find_linux_gui_browser() -> str | None:
    """Return the path to a real graphical browser, or None on a headless box.

    Only used on Linux/BSD. We never fall back to the stdlib ``webbrowser``
    module here: on a server it happily launches a terminal browser
    (w3m/links/lynx) that grabs the TTY. We require both a display server and a
    known GUI-browser binary; anything short of that means "headless server,
    just print the URL". Note ``DISPLAY`` alone is not enough — SSH X11
    forwarding and stale tmux environments set it on machines with no browser,
    so the binary probe is the real gate.
    """
    if not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        return None
    for name in _LINUX_GUI_BROWSERS:
        path = shutil.which(name)
        if path:
            return path
    return None


def _open_auth_url(url: str) -> None:
    """Best-effort open the sign-in URL, never hijacking the terminal.

    On macOS/Windows the OS opener always routes to the desktop GUI, so we let
    the stdlib handle it. On Linux/BSD we launch a real GUI browser ourselves,
    fully detached (new session, stdio to /dev/null) so that even a misfire can
    never block this TTY. If no GUI browser is found we do nothing and rely on
    the printed URL + paste-key fallback the caller already displays.
    """
    system = platform.system()
    if system in ("Darwin", "Windows"):
        try:
            webbrowser.open(url)
        except Exception:
            pass
        return

    browser = _find_linux_gui_browser()
    if not browser:
        return
    try:
        subprocess.Popen(
            [browser, url],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except Exception:
        pass


def authenticate_via_browser(auth_url="https://vicoa.ai"):
    """Connect Vicoa CLI via browser and return the API key"""

    # Generate a secure random state parameter
    state = secrets.token_urlsafe(32)

    # Start local server to receive the callback
    server = AuthHTTPServer(("127.0.0.1", 0), AuthCallbackHandler)
    server.state = state
    server.api_key = None
    port = server.server_port

    # Construct the auth URL
    auth_base = auth_url.rstrip("/")
    auth_url = f"{auth_base}/cli-auth?port={port}&state={urllib.parse.quote(state)}"

    print("\nOWelcome to Vicoa")
    print("Browser didn't open? Use the url below to sign in:")
    print(f"\n  {auth_url}\n")

    # Run server in a thread
    server_thread = threading.Thread(target=server.serve_forever)
    server_thread.daemon = True
    server_thread.start()

    # Open a browser only when a real GUI browser is present, and launch it
    # detached so it can never hijack this TTY. On a headless server this is a
    # no-op and we rely on the printed URL + paste-key fallback above — never a
    # terminal browser (w3m/links/lynx).
    _open_auth_url(auth_url)

    print("After signing in to Vicoa:")
    print("  • Click the 'Connect' button in your browser, or")
    print("  • Generate an API key, copy it, and paste it below")

    print(
        "\nPaste API key here (or wait for browser connection): ",
        end="",
        flush=True,
    )

    import select as _select

    api_key = None
    start_time = time.time()
    timeout = 300

    while time.time() - start_time < timeout:
        # Check if browser authenticated
        if server.api_key:
            print("\n✓ Vicoa CLI connected!")
            api_key = server.api_key
            break

        # Poll stdin without blocking — works in frozen binaries unlike subprocess(sys.executable)
        try:
            readable, _, _ = _select.select([sys.stdin], [], [], 0.1)
            if readable:
                line = sys.stdin.readline().strip()
                if line:
                    print("✓ Token received!")
                    api_key = line
                    break
        except (OSError, ValueError):
            time.sleep(0.1)

    if not api_key:
        print("\n✗ Authentication timed out")

    # If we got the API key, wait a bit for the browser to process
    if api_key and server.api_key:
        time.sleep(1.5)  # Give browser time to receive response and start redirect

    # Shutdown server in a separate thread to avoid deadlock
    def shutdown_server():
        server.shutdown()

    shutdown_thread = threading.Thread(target=shutdown_server)
    shutdown_thread.start()
    shutdown_thread.join(timeout=1)  # Wait max 1 second for shutdown

    server.server_close()

    if api_key:
        return api_key
    else:
        raise Exception("Authentication failed - no API key received")


def ensure_api_key(args):
    """Ensure API key is available, authenticate if needed"""
    # Check if API key is provided via argument
    if hasattr(args, "api_key") and args.api_key:
        return args.api_key

    # Check if API key is in environment variable
    env_api_key = os.environ.get("VICOA_API_KEY")
    if env_api_key:
        return env_api_key

    # Try to load from storage, keyed by the deployment this invocation targets
    # so a self-host key and the cloud key can coexist.
    base_url = getattr(args, "base_url", None) or DEFAULT_API_URL
    api_key = load_stored_api_key(base_url)
    if api_key:
        return api_key

    # Authenticate via browser
    print("Starting Vicoa CLI connection...")
    # Fall back to DEFAULT_AUTH_URL (which honours VICOA_AUTH_URL) rather than a
    # hardcoded vicoa.ai, so a self-hosted CLI reached from a subcommand that
    # never declared --auth-url still opens the right dashboard for login.
    auth_url = getattr(args, "auth_url", None) or DEFAULT_AUTH_URL
    try:
        api_key = authenticate_via_browser(auth_url)
        save_api_key(api_key, base_url)
        print("Vicoa CLI connected. API key saved.")
        return api_key
    except Exception as e:
        raise Exception(f"Authentication failed: {str(e)}")


def headless_module_for(agent_type: str) -> tuple[str, str]:
    """The headless runner module for an agent, and the argv[0] it runs under."""
    if agent_type == "codex":
        # Native `codex app-server` is the only supported codex backend; the
        # legacy codex-acp adapter is retired. This is the single route every
        # caller reaches codex through — the frozen daemon bundle (which can
        # only invoke exposed subcommands, i.e. `vicoa headless --agent codex`)
        # and dev runs (`python -m vicoa.cli headless`) both land here.
        return "integrations.headless.codex_native", "headless_codex_native"
    if agent_type == "opencode":
        return "integrations.headless.opencode_acp", "headless_opencode_acp"
    if _runs_on_generic_acp(agent_type):
        return "integrations.headless.generic_acp", f"headless_{agent_type}"
    if agent_type in PI_FAMILY_AGENT_CHOICES:
        # Native RPC wrapper shared by pi and omp; `--agent` picks the row in
        # PI_FAMILY_AGENTS. Same single-route posture as codex: the frozen
        # daemon bundle can only invoke exposed subcommands, so both it and a
        # dev `python -m vicoa.cli headless` land here.
        return "integrations.headless.pi_native", f"headless_{agent_type}"
    if agent_type in ANTIGRAVITY_AGENT_CHOICES:
        # Same single-route posture as codex/pi: the frozen daemon bundle
        # (`vicoa headless --agent antigravity`) and a dev run both land here.
        return "integrations.headless.antigravity.runner", "headless_antigravity"
    return "integrations.headless.claude_code", "headless_claude"


def cmd_headless(args, unknown_args):
    """Handle the 'headless' subcommand"""
    api_key = ensure_api_key(args)

    # Sync slash commands to backend, off the session's start path.
    agent_type = getattr(args, "agent", "claude").lower()
    base_url = getattr(args, "base_url", DEFAULT_API_URL)
    sync_user_commands_async(api_key, base_url, agent_type)

    # Sync project files to backend
    import os

    project_path = os.getcwd()
    sync_project_files_async(api_key, base_url, project_path)

    # Import and run the selected headless module
    import importlib

    agent_type = getattr(args, "agent", "claude").lower()
    module_name, argv_prog = headless_module_for(agent_type)

    module = importlib.import_module(module_name)
    headless_main = getattr(module, "main")

    # Standby (prewarm) launch, see vicoa.standby: the runner brings its engine
    # up and waits on stdin for the go before it registers. Only a runner that
    # can do that opts in; the daemon never asks another one.
    if getattr(args, "standby", False):
        from vicoa.standby import STANDBY_ENV

        if not getattr(module, "SUPPORTS_ENGINE_STANDBY", False):
            print(
                f"--standby is not supported for agent {agent_type!r}", file=sys.stderr
            )
            sys.exit(2)
        os.environ[STANDBY_ENV] = "1"
    elif not (getattr(args, "session_id", None) or getattr(args, "resume", None)):
        # Run by hand inside another session, this one still needs its own id.
        os.environ.pop("VICOA_AGENT_INSTANCE_ID", None)

    # Prepare sys.argv for the headless runner
    original_argv = sys.argv
    new_argv = [argv_prog, "--api-key", api_key]

    if hasattr(args, "base_url") and args.base_url:
        new_argv.extend(["--base-url", args.base_url])

    if hasattr(args, "name") and args.name:
        new_argv.extend(["--name", args.name])

    if hasattr(args, "session_id") and args.session_id:
        new_argv.extend(["--session-id", args.session_id])

    # Agent-agnostic: every wrapper accepts --system-prompt and picks its own
    # delivery channel, so this sits above the per-agent split deliberately.
    if getattr(args, "system_prompt", None):
        new_argv.extend(["--system-prompt", args.system_prompt])

    if agent_type == "claude":
        # Claude headless-specific flags
        if hasattr(args, "prompt") and args.prompt:
            new_argv.extend(["--prompt", args.prompt])

        if hasattr(args, "permission_mode") and args.permission_mode:
            new_argv.extend(["--permission-mode", args.permission_mode])

        if hasattr(args, "allowed_tools") and args.allowed_tools:
            new_argv.extend(["--allowed-tools", args.allowed_tools])

        if hasattr(args, "disallowed_tools") and args.disallowed_tools:
            new_argv.extend(["--disallowed-tools", args.disallowed_tools])

        if hasattr(args, "cwd") and args.cwd:
            new_argv.extend(["--cwd", args.cwd])

        if hasattr(args, "enable_thinking") and args.enable_thinking:
            new_argv.append("--enable-thinking")

        if hasattr(args, "debug") and args.debug:
            new_argv.append("--debug")
    else:
        # Native codex + ACP wrappers use project path.
        project_path = getattr(args, "cwd", None) or os.getcwd()
        new_argv.extend(["--project-path", project_path])
        if hasattr(args, "prompt") and args.prompt:
            new_argv.extend(["--prompt", args.prompt])
        if agent_type == "codex":
            # --model / --reasoning-effort / --auth-method are not headless
            # subcommand flags, so they arrive in unknown_args and are
            # appended below. permission_mode IS a known headless flag, so
            # forward it explicitly to codex_native.
            if getattr(args, "permission_mode", None):
                new_argv.extend(["--permission-mode", args.permission_mode])
        if _runs_on_generic_acp(agent_type):
            new_argv.extend(["--agent", agent_type])
            if getattr(args, "permission_mode", None):
                new_argv.extend(["--permission-mode", args.permission_mode])
        if agent_type in PI_FAMILY_AGENT_CHOICES:
            new_argv.extend(["--agent", agent_type])
            if getattr(args, "permission_mode", None):
                new_argv.extend(["--permission-mode", args.permission_mode])
            # --model / --thinking-effort are not `headless` subcommand flags,
            # so they arrive in unknown_args and are appended below.
        if agent_type in ANTIGRAVITY_AGENT_CHOICES:
            if getattr(args, "permission_mode", None):
                new_argv.extend(["--permission-mode", args.permission_mode])
            # --model / --conversation-id arrive in unknown_args, appended below.

    # Pass through unknown args to the selected headless runner.
    if unknown_args:
        new_argv.extend(unknown_args)

    try:
        sys.argv = new_argv
        headless_main()
    finally:
        sys.argv = original_argv


def _enable_windows_vt() -> None:
    """Turn on ANSI escape processing for the Windows console; no-op elsewhere.

    Modern terminals (Windows Terminal, PowerShell 7) enable this already, but
    legacy conhost does not, so the cursor-movement escapes below would print
    literally. Best-effort: any failure just leaves the console as-is.
    """
    if os.name != "nt":
        return
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        STD_OUTPUT_HANDLE = -11
        ENABLE_VIRTUAL_TERMINAL_PROCESSING = 0x0004
        handle = kernel32.GetStdHandle(STD_OUTPUT_HANDLE)
        mode = ctypes.c_uint32()
        if kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
            kernel32.SetConsoleMode(
                handle, mode.value | ENABLE_VIRTUAL_TERMINAL_PROCESSING
            )
    except Exception:
        pass


def _arrow_yes_no(question: str) -> bool:
    """Arrow-key Yes/No prompt. Returns True for Yes, False for No/cancel."""
    RESET = "\x1b[0m"
    BOLD = "\x1b[1m"
    DIM = "\x1b[2m"
    CYAN = "\x1b[36m"

    options = ["Yes", "No"]

    def _render(selected: int) -> None:
        sys.stdout.write(f"{question}\r\n")
        for i, opt in enumerate(options):
            if i == selected:
                sys.stdout.write(f"{CYAN}{BOLD}> {opt}{RESET}\r\n")
            else:
                sys.stdout.write(f"  {DIM}{opt}{RESET}\r\n")
        sys.stdout.flush()

    def _clear(lines: int) -> None:
        for _ in range(lines):
            sys.stdout.write("\x1b[1A\x1b[2K")
        sys.stdout.flush()

    if not sys.stdin.isatty():
        return False

    selected = 0
    total_lines = 1 + len(options)  # question + options

    # Windows has no termios/tty (they are POSIX-only, and the frozen build
    # ships without them, so importing crashes the process). Read keys through
    # msvcrt instead. This branch must come before any termios import.
    if os.name == "nt":
        import msvcrt

        _enable_windows_vt()
        _render(selected)
        while True:
            ch = msvcrt.getwch()
            # Arrow keys arrive as a two-char sequence: a \x00 or \xe0 prefix
            # then H (up) / P (down). Either arrow just toggles the two options.
            if ch in ("\x00", "\xe0"):
                ch2 = msvcrt.getwch()
                if ch2 in ("H", "P"):
                    selected = 1 - selected
            elif ch in ("\r", "\n"):
                _clear(total_lines)
                return selected == 0
            elif ch == "\x03":  # Ctrl-C
                _clear(total_lines)
                return False
            _clear(total_lines)
            _render(selected)

    import tty
    import termios

    fd = sys.stdin.fileno()
    old = termios.tcgetattr(fd)
    try:
        tty.setraw(fd)
        _render(selected)
        while True:
            ch = sys.stdin.read(1)
            if ch == "\x1b":
                ch2 = sys.stdin.read(1)
                if ch2 == "[":
                    ch3 = sys.stdin.read(1)
                    if ch3 in ("A", "B"):
                        selected = 1 - selected
            elif ch in ("\r", "\n"):
                _clear(total_lines)
                return selected == 0
            elif ch in ("\x03", "\x04"):
                _clear(total_lines)
                return False
            _clear(total_lines)
            _render(selected)
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, old)


def _resolve_local_listener_settings(args):
    """Validate the desktop local-listener flags; None when not requested.

    The nonce arrives via VICOA_LOCAL_NONCE (never argv — process lists leak),
    and the allowed renderer origin via VICOA_LOCAL_ORIGIN.
    """
    local_listener = getattr(args, "local_listener", False)
    local_only = getattr(args, "local_only", False)
    if local_only and not local_listener:
        print("Error: --local-only requires --local-listener.")
        sys.exit(2)
    if not local_listener:
        return None

    local_port = getattr(args, "local_port", None)
    if not local_port:
        print("Error: --local-listener requires --local-port <port>.")
        sys.exit(2)
    nonce = os.environ.get("VICOA_LOCAL_NONCE", "").strip()
    if not nonce:
        print(
            "Error: --local-listener requires the VICOA_LOCAL_NONCE "
            "environment variable (refusing to start an unauthenticated "
            "local listener)."
        )
        sys.exit(2)

    from vicoa.local_server.runner import LocalListenerSettings

    return LocalListenerSettings(
        port=int(local_port),
        nonce=nonce,
        allowed_origin=os.environ.get("VICOA_LOCAL_ORIGIN", "http://localhost:3000"),
        local_only=local_only,
    )


def cmd_machine_daemon(args):
    """Run the machine daemon to handle remote spawn requests."""
    local_settings = _resolve_local_listener_settings(args)

    if local_settings is not None and local_settings.local_only:
        # Local (logged-out) mode is DISABLED: the desktop app is
        # login-required, and no user session data may be created or stored
        # in ~/.vicoa/local_store.db. The previous dispatch is kept below,
        # commented out, until local mode is removed for good.
        print(
            "Error: --local-only (logged-out local mode) is disabled — "
            "sign in and run the daemon with credentials."
        )
        sys.exit(2)
        # Logged-out desktop mode: no credentials, no browser auth, no
        # machine registration / heartbeat / cloud WS / spawn polling — the
        # local server carries everything. The per-base-url daemon state
        # machinery is skipped too: the base URL is this launch's loopback
        # port, so there is no cloud daemon identity to collide with.
        # from vicoa.local_server.runner import run_local_only_daemon
        #
        # try:
        #     run_local_only_daemon(
        #         settings=local_settings,
        #         cli_version=get_current_version(),
        #     )
        # except KeyboardInterrupt:
        #     print("\n[INFO] Daemon stopped by user")
        # return

    base_url = getattr(args, "base_url", DEFAULT_API_URL) or DEFAULT_API_URL
    # Upgrade-path safety: if the state file is still the legacy flat shape,
    # migrate it under the right URL bucket BEFORE the collision lookup, so
    # a user upgrading while their old daemon is running (or who just stopped
    # it before upgrading) sees us as the same machine on the backend.
    migrate_legacy_flat_state(base_url)
    existing_pid = find_running_daemon_pid(base_url)
    if existing_pid is not None and existing_pid != os.getpid():
        if getattr(args, "takeover", False):
            # Non-interactive replacement (desktop shell spawn): never prompt.
            # Same stop mechanics as the interactive path below —
            # stop_background_daemon does SIGTERM, waits, falls back to
            # SIGKILL, and clears the persisted PID (machine_id survives so
            # we re-register as the same machine).
            print(
                f"[daemon] takeover: stopping existing daemon "
                f"(pid {existing_pid}) for {base_url}"
            )
            stopped, message = stop_background_daemon(base_url=base_url)
            if not stopped:
                print(f"Failed to stop existing daemon: {message}")
                sys.exit(1)
            print(
                f"[daemon] takeover: stopped daemon pid {existing_pid}; "
                "starting replacement"
            )
        else:
            confirmed = _arrow_yes_no(
                f"A Vicoa daemon is already running for {base_url}. "
                "Stop it and start a new one?"
            )
            if not confirmed:
                print(
                    f"Run 'vicoa stop daemon --base-url {base_url}' "
                    "to stop it manually."
                )
                return
            stopped, message = stop_background_daemon(base_url=base_url)
            if not stopped:
                print(f"Failed to stop existing daemon: {message}")
                sys.exit(1)
            print("Existing daemon stopped.")

    api_key = ensure_api_key(args)

    poll_interval = getattr(args, "poll_interval", 5) or 5
    heartbeat_interval = getattr(args, "heartbeat_interval", 30) or 30

    try:
        if local_settings is not None:
            # Credentialed daemon plus the desktop local listener (RPC/pty
            # served on 127.0.0.1; chat still flows through the cloud).
            from vicoa.local_server.runner import run_daemon_with_local_listener

            run_daemon_with_local_listener(
                api_key=api_key,
                base_url=args.base_url,
                settings=local_settings,
                poll_interval=poll_interval,
                heartbeat_interval=heartbeat_interval,
                cli_version=get_current_version(),
            )
        else:
            run_daemon(
                api_key=api_key,
                base_url=args.base_url,
                poll_interval=poll_interval,
                heartbeat_interval=heartbeat_interval,
                cli_version=get_current_version(),
            )
    except KeyboardInterrupt:
        print("\n[INFO] Daemon stopped by user")


def cmd_ls(args) -> None:
    base_url = getattr(args, "base_url", None) or DEFAULT_API_URL
    api_key = load_stored_api_key(base_url) or os.environ.get("VICOA_API_KEY")
    _cmd_ls(args, api_key=api_key)


def _daemon_launch_directory(args) -> str:
    explicit_project_path = getattr(args, "project_path", None)
    explicit_cwd = getattr(args, "cwd", None)
    launch_directory = explicit_project_path or explicit_cwd or os.getcwd()
    return os.path.abspath(os.path.expanduser(launch_directory))


def maybe_start_machine_daemon(args, api_key: str) -> None:
    """Start the machine daemon in the background unless disabled or already running."""
    if getattr(args, "no_daemon", False):
        return

    base_url = getattr(args, "base_url", DEFAULT_API_URL)
    launch_directory = _daemon_launch_directory(args)

    result: DaemonStartResult | None = None
    try:
        result = ensure_background_daemon_running(
            api_key=api_key,
            base_url=base_url,
            cwd=launch_directory,
        )
    except Exception:
        # Daemon autostart should never block interactive CLI usage.
        pass

    if result is DaemonStartResult.MACHINE_LIMIT:
        # The plan has no room for this host. Unlike a dead credential this is
        # not fatal to the agent — the session still runs and still reaches the
        # app — so warn and carry on rather than refusing to start something
        # the user can perfectly well use. What they lose is this machine
        # showing up in Vicoa, and they would otherwise have no way to know.
        entry = read_daemon_entry(base_url)
        print(
            machine_limit_message(
                entry.get("machine_limit_detail")
                or "This account has no room for another machine.",
                entry.get("machine_limit_upgrade_url") or "",
            )
        )
        return

    if result is DaemonStartResult.AUTH_INVALID:
        # The credential is dead (revoked key / deleted account) and re-auth
        # hasn't happened. Exit before launching the agent — otherwise the
        # wrapper would register an agent instance, FK-violate on
        # `agent_types_user_id_fkey`, get 401 from PR #45's handler, and tear
        # the link down anyway. Skipping that round-trip keeps the backend
        # logs clean and avoids a half-started agent the user didn't ask for.
        print("Vicoa is disconnected (credential expired), run vicoa --auth")
        sys.exit(1)


def update_machine_recent_directories(args, api_key: str) -> None:
    """Register the current CLI directory so it appears in machine recent directories."""
    base_url = getattr(args, "base_url", DEFAULT_API_URL) or DEFAULT_API_URL
    launch_directory = _daemon_launch_directory(args)
    display_directory = get_project_path(launch_directory)

    try:
        # Runs on a background thread, so it can afford to wait out a daemon
        # the CLI just autostarted (first run on this machine); once the
        # daemon has registered, this is a plain state-file read.
        machine_id = wait_for_machine_id(base_url)
        if machine_id is None:
            # No daemon has registered for this base_url — nothing to link.
            return

        from vicoa.sdk.client import VicoaClient

        with VicoaClient(api_key=api_key, base_url=base_url) as client:
            client.update_machine_recent_directory(
                machine_id,
                display_directory,
                cli_version=get_current_version(),
                python_version=platform.python_version(),
            )
    except Exception:
        # Recent-directory updates should not block CLI startup.
        pass


def update_machine_recent_directories_async(args, api_key: str) -> None:
    """Run recent-directory update in background so command startup is not blocked."""

    thread = threading.Thread(
        target=update_machine_recent_directories,
        args=(args, api_key),
        daemon=True,
        name="vicoa-recent-directories-sync",
    )
    thread.start()


def _windows_unsupported_message() -> str:
    return (
        "This is not supported on Windows yet.\n"
        "\n"
        "You can still use Vicoa by running the background daemon:\n"
        "\n"
        "    vicoa daemon\n"
        "\n"
        "The daemon connects this machine to your Vicoa account.\n"
        "You can start new coding sessions from Vicoa mobile app or the web dashboard (https://vicoa.ai)\n"
    )


def _codex_terminal_unsupported_message(from_default: bool) -> str:
    """What `vicoa codex` prints now that the terminal Codex mode is gone.

    Codex still runs from the app: the daemon drives the user's own `codex
    app-server` (integrations.headless.codex_native). Only the terminal mode,
    which needed a bundled fork of the Codex CLI, was removed.
    """
    lines = [
        "`vicoa codex` is no longer supported.",
        "Start Codex from the Vicoa app, or from this terminal:",
        f"  vicoa session start --agent codex --dir {shlex.quote(os.getcwd())}",
    ]
    if from_default:
        lines += [
            "",
            "Codex is set as your default agent. To change it:",
            "  vicoa --set-default claude",
        ]
    return "\n".join(lines)


def _check_agent_platform_support() -> Optional[str]:
    """Return a user-facing message if no terminal agent can run here, else None.

    Rules:
    - Windows: no interactive agent is supported; user should run `vicoa daemon`.
    - macOS / Linux: everything supported.
    """
    if platform.system() == "Windows":
        return _windows_unsupported_message()

    return None


def run_agent_default(args, unknown_args):
    """Run the agent locally without the relay."""
    agent = getattr(args, "agent", "claude").lower()

    # Before auth, the daemon and the syncs below: `vicoa codex` has nothing
    # to launch any more, so it must not prompt for a login first.
    if agent == "codex":
        print(
            _codex_terminal_unsupported_message(
                from_default=getattr(args, "agent_from_default", False)
            ),
            file=sys.stderr,
        )
        sys.exit(1)

    unsupported_msg = _check_agent_platform_support()
    if unsupported_msg is not None:
        print()
        print(unsupported_msg)
        print()
        sys.exit(0)

    api_key = ensure_api_key(args)
    # Daemon first: on a machine's first run the recent-directory sync below
    # needs the machine_id the daemon is about to register.
    maybe_start_machine_daemon(args, api_key)
    update_machine_recent_directories_async(args, api_key)

    # Sync slash commands to backend
    base_url = getattr(args, "base_url", DEFAULT_API_URL)
    sync_user_commands(api_key, base_url, agent)

    # Sync project files to backend
    import os

    project_path = os.getcwd()
    sync_project_files_async(api_key, base_url, project_path)

    # Handle --resume flag: update agent instance status and set as agent_instance_id
    resume_session_id = getattr(args, "resume", None)
    if resume_session_id:
        try:
            from vicoa.sdk.client import VicoaClient
            from vicoa.sdk.exceptions import APIError

            base_url = getattr(args, "base_url", DEFAULT_API_URL)
            client = VicoaClient(api_key=api_key, base_url=base_url)
            resume_target = resume_session_id
            try:
                # Update status to ACTIVE when resuming
                client.update_agent_instance_status(resume_session_id, "ACTIVE")
            except (ValueError, APIError) as exc:
                if isinstance(exc, APIError) and exc.status_code not in (404, 422):
                    raise
                # Not a Vicoa session id. It may be the agent's own id for a
                # session on this computer: one already imported resolves to
                # its Vicoa session, one that isn't is offered for import.
                from vicoa.commands.local_import import resolve_resume_target

                resolved = resolve_resume_target(
                    args, api_key, resume_session_id, agent
                )
                if resolved is None:
                    sys.exit(1)
                resolved_agent, resume_target = resolved
                if resolved_agent != "claude" or agent != "claude":
                    # Only Claude's terminal wrapper resumes by session id.
                    print(
                        f"Session {resume_target} is in Vicoa. Continue it with "
                        "Resume in the Vicoa app or the web dashboard."
                    )
                    sys.exit(0)
                client.update_agent_instance_status(resume_target, "ACTIVE")
            # Set as agent_instance_id so it's used for the session
            args.agent_instance_id = resume_target

            # Add --resume flag to unknown_args so it's passed to the agent CLI
            unknown_args = list(unknown_args) if unknown_args else []
            unknown_args.extend(["--resume", resume_target])
        except SystemExit:
            raise
        except Exception as e:
            print(f"Warning: Failed to update session status: {e}")

    env = os.environ.copy()
    env["VICOA_API_KEY"] = api_key

    # Reuse base_url from earlier to avoid redundant getattr
    if base_url:
        env["VICOA_API_URL"] = base_url
        env["VICOA_BASE_URL"] = base_url

    agent_instance_id = getattr(args, "agent_instance_id", None)
    if agent_instance_id:
        env["VICOA_AGENT_INSTANCE_ID"] = agent_instance_id

    if getattr(args, "name", None):
        env["VICOA_AGENT_DISPLAY_NAME"] = args.name

    if (
        agent in GENERIC_ACP_AGENT_CHOICES
        or agent in PI_FAMILY_AGENT_CHOICES
        or agent in ANTIGRAVITY_AGENT_CHOICES
    ):
        # These agents integrate via a headless wrapper only (ACP for the
        # generic set, native RPC for pi/omp, stream-json for antigravity);
        # there is no vicoa TUI wrapper for them.
        print(
            f"Terminal (TUI) mode isn't available for '{agent}'. "
            f"Start a session from the Vicoa app or web dashboard, or run:\n"
            f"  vicoa session start --agent {agent} --dir {shlex.quote(os.getcwd())}",
            file=sys.stderr,
        )
        sys.exit(1)

    if agent == "opencode":
        from vicoa.agents.opencode import run_opencode

        exit_code = run_opencode(args, unknown_args, api_key)
        if exit_code is None:
            exit_code = 0
        if exit_code != 0:
            sys.exit(exit_code)
        return

    # Determine which agent module to run
    if agent == "claude":
        module = "integrations.cli_wrappers.claude_code"
    elif agent == "amp":
        module = "integrations.cli_wrappers.amp.amp"
    else:
        print(f"Error: Unknown agent '{agent}'", file=sys.stderr)
        sys.exit(1)

    # Run the agent module (handles both frozen and normal mode)
    args_list = [agent] + (list(unknown_args) if unknown_args else [])
    run_python_module(module, args_list, env)


def cmd_mcp(args):
    """Handle the 'mcp' subcommand"""
    # Build arguments for the MCP server
    args_list = ["mcp_server"]

    if args.api_key:
        args_list.extend(["--api-key", args.api_key])
    if args.base_url:
        args_list.extend(["--base-url", args.base_url])
    if args.permission_tool:
        args_list.append("--permission-tool")
    if args.git_diff:
        args_list.append("--git-diff")
    if args.agent_instance_id:
        args_list.extend(["--agent-instance-id", args.agent_instance_id])
    if args.disable_tools:
        args_list.append("--disable-tools")

    try:
        run_python_module("servers.mcp.stdio_server", args_list)
    except KeyboardInterrupt:
        print("\n[INFO] MCP server stopped by user")
        sys.exit(0)


def add_runner_arguments(parser: argparse.ArgumentParser) -> None:
    """Arguments shared by both default and terminal subcommands."""

    parser.add_argument(
        "--api-key", help="API key for authentication (uses stored key if not provided)"
    )
    parser.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help="Base URL of the Vicoa API server",
    )
    parser.add_argument(
        "--auth-url",
        default=DEFAULT_AUTH_URL,
        help="Base URL of the Vicoa frontend for authentication",
    )
    parser.add_argument(
        "--agent",
        choices=AGENT_CHOICES,
        default="claude",
        help="Which AI agent to use (default: claude code)",
    )
    parser.add_argument(
        "--name",
        default=None,
        help=(
            "Name of the agent instance when registering the session "
            "(defaults to the underlying agent name)"
        ),
    )
    parser.add_argument(
        "--agent-instance-id",
        type=str,
        help="Pre-existing agent instance ID to use for this session",
    )
    parser.add_argument(
        "--task",
        metavar="TASK_ID",
        default=None,
        help=(
            "Link this session to a task (full UUID from `vicoa task ls`). To "
            "link or unlink an existing session, use `vicoa session --task`."
        ),
    )
    parser.add_argument(
        "--resume",
        type=str,
        metavar="SESSION_ID",
        help="Resume a previous session by session ID (updates status to ACTIVE)",
    )
    parser.add_argument(
        "--no-daemon",
        action="store_true",
        help="Do not auto-start the background Vicoa daemon for this run",
    )


def add_global_arguments(parser: argparse.ArgumentParser) -> None:
    """Add global arguments that work across all subcommands."""

    parser.add_argument(
        "--auth",
        action="store_true",
        help="Authenticate or re-authenticate with Vicoa",
    )
    parser.add_argument(
        "--reauth",
        action="store_true",
        help="Force re-authentication even if API key exists",
    )
    parser.add_argument(
        "--version", action="store_true", help="Show version information"
    )
    parser.add_argument(
        "--set-default",
        nargs="?",
        const="__USE_AGENT__",
        help=(
            "Set default agent for future runs. Use without a value to use the current --agent, "
            "or pass an agent name (claude|amp|codex)."
        ),
    )
    add_runner_arguments(parser)


def sync_user_commands(api_key: str, base_url: str, agent_type: str = "claude"):
    """Sync the user's slash commands and skills to the backend.

    Claude scans ~/.claude + ./.claude (commands and skills); Codex scans
    ~/.codex/prompts plus the ~/.agents/skills, ~/.codex/skills, and
    ./.agents/skills skill dirs. Agents without a local source scan empty
    and skip the upload.

    Args:
        api_key: Vicoa API key
        base_url: Vicoa API base URL
        agent_type: Agent type ('claude', 'codex', or 'opencode')
    """
    try:
        from integrations.cli_wrappers.claude_code.command_sync import (
            scan_agent_commands,
        )
        from vicoa.sdk.client import VicoaClient

        # Scan for commands
        commands = scan_agent_commands(agent_type)

        if not commands:
            # No commands to sync
            return

        # Sync to backend
        client = VicoaClient(api_key=api_key, base_url=base_url)
        client.sync_commands(agent_type=agent_type, commands=commands)
    except Exception:
        # Silently fail - don't block agent startup if command sync fails
        pass


# File syncing is now handled by vicoa.file_sync module
# (scan_project_files and sync_project_files have been moved there)


def main():
    """Main entry point with subcommand support"""
    # Create main parser
    parser = argparse.ArgumentParser(
        description="Vicoa - AI Agent Dashboard and Tools",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  # Start Claude chat (default)
  vicoa
  vicoa --api-key YOUR_API_KEY

  # Start OpenCode chat
  vicoa opencode
  vicoa opencode --api-key YOUR_API_KEY

  # Start Amp chat
  vicoa --agent=amp
  vicoa --agent=amp --api-key YOUR_API_KEY

  # Resume a previous session
  vicoa --resume SESSION_ID

  # Start a Codex session on this machine (continue it in the Vicoa app)
  vicoa session start --agent codex --dir .

  # Run MCP stdio server
  vicoa mcp
  vicoa mcp --git-diff

  # Stop the local background connection
  vicoa stop
  vicoa disconnect

  # Authenticate
  vicoa --auth

  # Show version
  vicoa --version

  # Set default agent for future runs
  vicoa --set-default opencode
  # or equivalently
  vicoa --agent opencode --set-default
        """,
    )

    # Add global arguments
    add_global_arguments(parser)

    # Create subparsers
    subparsers = parser.add_subparsers(dest="command", help="Available commands")

    # 'mcp' subcommand
    mcp_parser = subparsers.add_parser("mcp", help="Run MCP stdio server")
    mcp_parser.add_argument(
        "--permission-tool",
        action="store_true",
        help="Enable Claude Code permission prompt tool",
    )
    mcp_parser.add_argument(
        "--git-diff",
        action="store_true",
        help="Enable git diff capture for log_step and ask_question",
    )
    mcp_parser.add_argument(
        "--agent-instance-id",
        type=str,
        help="Pre-existing agent instance ID to use for this session",
    )
    mcp_parser.add_argument(
        "--api-key",
        type=str,
        help="API key to use for the MCP server",
    )
    mcp_parser.add_argument(
        "--disable-tools",
        action="store_true",
        help="Disable all tools except the permission tool",
    )

    # What the daemon starts every session with. Left out of the help: a person
    # or an agent starts one with `vicoa session start`.
    headless_parser = subparsers.add_parser("headless")
    # Add the same global arguments to headless subcommand
    headless_parser.add_argument(
        "--api-key", help="API key for authentication (uses stored key if not provided)"
    )
    headless_parser.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help="Base URL of the Vicoa API server",
    )
    headless_parser.add_argument(
        "--auth-url",
        default=DEFAULT_AUTH_URL,
        help="Base URL of the Vicoa frontend for authentication",
    )
    headless_parser.add_argument(
        "--agent",
        type=_headless_agent,
        default="claude",
        help=(
            "Which AI agent to use (default: claude code). One of: "
            f"{', '.join(AGENT_CHOICES)}, or an agent added with "
            "`vicoa provider add`"
        ),
    )
    headless_parser.add_argument(
        "--prompt",
        default=None,
        help="Optional initial prompt to POST as the first user message. "
        "When omitted, the session starts blank and waits for user input.",
    )
    headless_parser.add_argument(
        "--permission-mode",
        # No static choices: valid modes are per-agent (Claude SDK modes,
        # ACP session modes for cursor/gemini/copilot/kimi). The daemon
        # validates against the catalog before spawning; the wrapper
        # validates live against the agent's advertised modes.
        help="Permission mode for the selected agent (e.g. Claude: default/"
        "acceptEdits/plan/bypassPermissions/auto; ACP agents: their mode ids)",
    )
    headless_parser.add_argument(
        "--system-prompt",
        dest="system_prompt",
        default=None,
        help=(
            "Custom instructions from an agent profile. Delivered through the "
            "agent's own channel (see protocol/system_prompt.py) — a real system "
            "prompt where the agent has one, a per-turn prompt prefix otherwise."
        ),
    )
    headless_parser.add_argument(
        "--allowed-tools",
        type=str,
        help="Comma-separated list of allowed tools (e.g., 'Read,Write,Bash')",
    )
    headless_parser.add_argument(
        "--disallowed-tools",
        type=str,
        help="Comma-separated list of disallowed tools",
    )
    headless_parser.add_argument(
        "--cwd",
        type=str,
        help="Working directory for headless Claude (defaults to current directory)",
    )
    headless_parser.add_argument(
        "--enable-thinking",
        action="store_true",
        help="Enable thinking mode (sets MAX_THINKING_TOKENS=1024)",
    )
    headless_parser.add_argument(
        "--session-id",
        type=str,
        help="Session ID for the headless agent instance",
    )
    headless_parser.add_argument(
        "--standby",
        action="store_true",
        help=(
            "Prewarm: bring the agent up, then wait for one JSON line on stdin "
            '({"prompt": ...} to start, end of file to exit) before registering.'
        ),
    )
    headless_parser.add_argument(
        "--debug",
        action="store_true",
        help=(
            "Enable DEBUG logging in the headless session log "
            "(also honors VICOA_DEBUG=1 env var)."
        ),
    )

    # 'daemon' subcommand
    daemon_parser = subparsers.add_parser(
        "daemon",
        help="Run a background daemon that listens for remote session requests",
    )
    daemon_parser.add_argument(
        "--api-key", help="API key for authentication (uses stored key if not provided)"
    )
    daemon_parser.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help="Base URL of the Vicoa API server",
    )
    daemon_parser.add_argument(
        "--auth-url",
        default=DEFAULT_AUTH_URL,
        help="Base URL of the Vicoa frontend for authentication",
    )
    daemon_parser.add_argument(
        "--poll-interval",
        type=int,
        default=5,
        help="Seconds between polling the server for new session requests (default: 5)",
    )
    daemon_parser.add_argument(
        "--heartbeat-interval",
        type=int,
        default=30,
        help="Seconds between daemon heartbeat updates (default: 30)",
    )
    daemon_parser.add_argument(
        "--takeover",
        action="store_true",
        help=(
            "If a daemon is already running for the same base URL, stop it "
            "non-interactively and start this one in its place (used by the "
            "desktop shell, which cannot answer prompts)"
        ),
    )
    daemon_parser.add_argument(
        "--local-listener",
        action="store_true",
        help=(
            "Serve the desktop app's local WebSocket/REST endpoint on "
            "127.0.0.1 (requires --local-port and the VICOA_LOCAL_NONCE "
            "environment variable; renderer origin via VICOA_LOCAL_ORIGIN)"
        ),
    )
    daemon_parser.add_argument(
        "--local-port",
        type=int,
        default=None,
        help="Loopback port for --local-listener (chosen by the desktop shell)",
    )
    daemon_parser.add_argument(
        "--local-only",
        action="store_true",
        help=(
            "Start without credentials: skip cloud registration/heartbeat/"
            "WebSocket entirely and serve sessions from the local store "
            "(desktop logged-out mode; requires --local-listener)"
        ),
    )

    # 'ls' subcommand — read-only enumeration of active sessions
    ls_parser = subparsers.add_parser(
        "ls",
        help="List active vicoa agent instances on this machine",
    )
    ls_parser.add_argument(
        "--json",
        action="store_true",
        help="Output raw JSON instead of the table",
    )

    # 'stop' subcommand — daemon / sessions / all, all with confirmation
    stop_parser = subparsers.add_parser(
        "stop",
        help="Stop daemon, sessions, or both (prompts for confirmation)",
    )
    stop_parser.add_argument(
        "target",
        nargs="?",
        default="daemon",
        help=(
            "What to stop: 'daemon' (default), 'sessions', 'all', "
            "or a full session id from `vicoa ls`."
        ),
    )
    stop_parser.add_argument(
        "--agent",
        choices=AGENT_CHOICES,
        help="When target=sessions/all, only stop sessions of this agent type",
    )
    stop_parser.add_argument(
        "-y",
        "--yes",
        action="store_true",
        help="Skip the confirmation prompt",
    )
    stop_parser.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help=(
            "Only stop the daemon for this base URL. "
            "Without it, `stop daemon` stops every running daemon."
        ),
    )

    # 'disconnect' alias — daemon-only stop, kept for backwards compat
    subparsers.add_parser(
        "disconnect",
        help="Alias for `vicoa stop daemon`",
    )

    # 'task' subcommand — manage the user's task backlog. Primary consumer is a
    # running agent (`vicoa task create ...`), so every leaf accepts --json.
    agent_parser = subparsers.add_parser(
        "agent",
        help="Your saved agents: list, create or remove them, and their memory",
    )
    agent_sub = agent_parser.add_subparsers(dest="agent_command")

    # Same argparse-parent trick as `task`, so flags work after the leaf verb.
    agent_common = argparse.ArgumentParser(add_help=False)
    agent_common.add_argument(
        "--api-key",
        help="API key (defaults to VICOA_API_KEY or the stored credential)",
    )
    agent_common.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help="Base URL of the Vicoa API server",
    )
    agent_common.add_argument(
        "--json",
        action="store_true",
        help="Output raw JSON instead of a table",
    )

    agent_ls = agent_sub.add_parser(
        "ls", parents=[agent_common], help="List your agents"
    )
    agent_ls.add_argument(
        "--include-archived",
        dest="include_archived",
        action="store_true",
        help="Also show archived agents",
    )

    agent_add = agent_sub.add_parser(
        "add", parents=[agent_common], help="Create an agent"
    )
    agent_add.add_argument("name", help="Agent name (unique, case-insensitive)")
    agent_add.add_argument(
        "--agent",
        required=True,
        help="Provider id, e.g. claude / codex / opencode (`session start --list-models`)",
    )
    agent_add.add_argument("--model", help="Model slug")
    agent_add.add_argument(
        "--effort",
        help="Effort — codex reasoning_effort, other agents thinking_effort",
    )
    agent_add.add_argument(
        "--permission-mode", dest="permission_mode", help="Permission mode"
    )
    agent_add.add_argument(
        "--opencode-mode", dest="opencode_mode", help="OpenCode agent mode (build|plan)"
    )
    agent_add.add_argument(
        "--instructions",
        "--system-prompt",
        dest="system_prompt",
        metavar="TEXT|@FILE",
        help="What this agent is for, in the first paragraph, then how it works; "
        "`@path` reads them from a file",
    )
    agent_add.add_argument(
        "--description",
        help="What this agent is for, given apart: it becomes the first paragraph "
        "of the instructions",
    )
    agent_add.add_argument("--emoji", help="Emoji shown when there's no avatar")
    agent_add.add_argument("--color", help="Fallback avatar colour")
    agent_add.add_argument(
        "--machine", metavar="MACHINE_ID", help="Default machine for new sessions"
    )
    agent_add.add_argument(
        "--project",
        metavar="PROJECT",
        help="Default project for new sessions: key (VIC), name, or id",
    )

    agent_rm = agent_sub.add_parser(
        "rm", parents=[agent_common], help="Delete an agent"
    )
    agent_rm.add_argument("name", help="Agent name")

    # An agent runs these about itself, from any of its sessions.
    agent_whose = argparse.ArgumentParser(add_help=False)
    agent_whose.add_argument(
        "--agent-profile",
        dest="agent_profile",
        metavar="NAME",
        help="Which agent (default: the one whose session this runs in)",
    )

    _REWRITE_HELP = "Replace the whole text with this Markdown; `-` reads stdin"
    _REVISION_HELP = (
        "With --rewrite: the revision the text was edited from. Lines added since "
        "then are kept"
    )
    agent_instructions = agent_sub.add_parser(
        "instructions",
        parents=[agent_common, agent_whose],
        help="Print what an agent is told to do, or change it",
    )
    agent_instructions_change = agent_instructions.add_mutually_exclusive_group()
    agent_instructions_change.add_argument(
        "--add", metavar="LINE", help="Add a line; `-` reads stdin"
    )
    agent_instructions_change.add_argument(
        "--remove",
        metavar="LINE",
        help="Drop a line of a list: the line, or a part that only it has",
    )
    agent_instructions_change.add_argument(
        "--rewrite", metavar="TEXT", help=_REWRITE_HELP
    )
    agent_instructions.add_argument("--revision", type=int, help=_REVISION_HELP)
    agent_instructions.add_argument(
        "--section",
        help="With --add: the heading to put it under, made if it isn't there",
    )

    agent_memory = agent_sub.add_parser(
        "memory",
        parents=[agent_common, agent_whose],
        help="Print an agent's memory, or replace it",
    )
    agent_memory.add_argument("--rewrite", metavar="TEXT", help=_REWRITE_HELP)
    agent_memory.add_argument("--revision", type=int, help=_REVISION_HELP)

    agent_remember = agent_sub.add_parser(
        "remember",
        parents=[agent_common, agent_whose],
        help="Add a line to an agent's memory",
    )
    agent_remember.add_argument("note", help="One short line; `-` reads stdin")
    agent_remember.add_argument(
        "--section", help="The heading to put it under, made if it isn't there"
    )

    agent_forget = agent_sub.add_parser(
        "forget",
        parents=[agent_common, agent_whose],
        help="Drop a line from an agent's memory",
    )
    agent_forget.add_argument(
        "note", help="The line, or a part that only it has; `-` reads stdin"
    )

    agent_report = agent_sub.add_parser(
        "report",
        parents=[agent_common],
        help="Post this session's result into the agent's chat with you",
    )
    agent_report.add_argument("text", help="The result; `-` reads stdin")

    task_parser = subparsers.add_parser(
        "task",
        help="List, read, create, update, comment on, or delete tasks",
    )
    task_sub = task_parser.add_subparsers(dest="task_command")

    # Auth/output flags shared by every task subcommand (argparse parent so they
    # work after the leaf verb, e.g. `vicoa task list --json`).
    task_common = argparse.ArgumentParser(add_help=False)
    task_common.add_argument(
        "--api-key",
        help="API key (defaults to VICOA_API_KEY or the stored credential)",
    )
    task_common.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help="Base URL of the Vicoa API server",
    )
    task_common.add_argument(
        "--json",
        action="store_true",
        help="Output raw JSON instead of a table",
    )

    # A project is addressed the way a person sees it: its key ("VIC", the
    # prefix on every task identifier), its name, or its id. `none` selects
    # No project. Resolved client-side in commands/project.py.
    _PROJECT_HELP = (
        "key (VIC), name, or id from `vicoa project ls`; `none` = No project"
    )

    task_ls = task_sub.add_parser("ls", parents=[task_common], help="List tasks")
    task_ls.add_argument(
        "--project",
        metavar="PROJECT",
        help=f"Only tasks in this project — {_PROJECT_HELP} (the unfiled ones)",
    )
    task_ls.add_argument(
        "--status", choices=TASK_STATUSES, help="Only tasks with this status"
    )
    task_ls.add_argument(
        "--priority", choices=TASK_PRIORITIES, help="Only tasks with this priority"
    )
    task_ls.add_argument(
        "--label",
        action="append",
        metavar="NAME",
        help=(
            "Only tasks carrying this label; `bug,docs` = any of them "
            "(repeatable: every --label must match)"
        ),
    )
    task_ls.add_argument(
        "--assignee",
        metavar="WHO",
        help="Only tasks assigned to `me`, `none`, an agent's name, or an id",
    )
    task_ls.add_argument(
        "--waiting-on",
        dest="waiting_on",
        metavar="WHO",
        help=(
            "Only tasks with an open question to this person: `me`, an email, "
            "a user id, or their name"
        ),
    )

    task_get = task_sub.add_parser(
        "get", parents=[task_common], help="Show one task's full details"
    )
    task_get.add_argument("task_id", help="Task identifier (VIC-42) or full UUID")

    def _add_assignee_args(parser: argparse.ArgumentParser) -> None:
        parser.add_argument(
            "--assignee",
            metavar="WHO",
            help=(
                "Assign to `me`, `self` (this session's agent), `none`, an agent "
                "by name (`vicoa agent ls`), or an id. An agent starts on the task "
                "right away unless --no-start"
            ),
        )
        parser.add_argument(
            "--no-start",
            dest="no_start",
            action="store_true",
            help="With --assignee <agent>: assign only, don't start a run",
        )

    task_create = task_sub.add_parser(
        "create", parents=[task_common], help="Create a task"
    )
    task_create.add_argument("title", help="Task title")
    task_create.add_argument(
        "--description", help="Longer description ('-' reads it from stdin)"
    )
    task_create.add_argument(
        "--project",
        metavar="PROJECT",
        help=f"Project to file under — {_PROJECT_HELP} (the default)",
    )
    task_create.add_argument(
        "--status", choices=TASK_STATUSES, help="Initial status (default: backlog)"
    )
    task_create.add_argument(
        "--priority", choices=TASK_PRIORITIES, help="Priority (default: none)"
    )
    task_create.add_argument(
        "--parent",
        metavar="TASK",
        help="Parent task, VIC-42 or UUID (creates a subtask)",
    )
    task_create.add_argument(
        "--label",
        action="append",
        metavar="NAME",
        help="Label to apply, by name (repeatable; `vicoa label ls`)",
    )
    task_create.add_argument(
        "--start", metavar="ISO8601", help="Start date, e.g. 2026-08-01"
    )
    task_create.add_argument(
        "--due", metavar="ISO8601", help="Due date, e.g. 2026-08-01T17:00:00Z"
    )
    _add_assignee_args(task_create)

    task_update = task_sub.add_parser(
        "update",
        parents=[task_common],
        help="Update one or more tasks (only the flags you pass change)",
    )
    task_update.add_argument(
        "task_ids",
        nargs="+",
        metavar="TASK",
        help="Task identifier (VIC-42) or full UUID; several apply the same change to each",
    )
    task_update.add_argument("--title", help="New title")
    task_update.add_argument(
        "--description", help="New description ('-' reads it from stdin)"
    )
    task_update.add_argument(
        "--project",
        metavar="PROJECT",
        help=(
            f"Move to this project — {_PROJECT_HELP}. A move reassigns the "
            "identifier (printed as VIC-20 → VIC2-2)"
        ),
    )
    task_update.add_argument(
        "--label",
        action="append",
        metavar="NAME",
        help="Set the labels to exactly these (repeatable)",
    )
    task_update.add_argument(
        "--add-label",
        dest="add_label",
        action="append",
        metavar="NAME",
        help="Add a label, keeping the rest (repeatable)",
    )
    task_update.add_argument(
        "--remove-label",
        dest="remove_label",
        action="append",
        metavar="NAME",
        help="Remove a label, keeping the rest (repeatable)",
    )
    task_update.add_argument("--status", choices=TASK_STATUSES, help="New status")
    task_update.add_argument("--priority", choices=TASK_PRIORITIES, help="New priority")
    task_update.add_argument(
        "--parent", metavar="TASK", help="New parent task, VIC-42 or UUID"
    )
    task_update.add_argument("--start", metavar="ISO8601", help="New start date")
    task_update.add_argument("--due", metavar="ISO8601", help="New due date")
    _add_assignee_args(task_update)

    task_comments = task_sub.add_parser(
        "comments",
        parents=[task_common],
        help="Read a task's comment thread",
    )
    task_comments.add_argument("task_id", help="Task identifier (VIC-42) or full UUID")
    task_comments.add_argument(
        "--activity",
        action="store_true",
        help="Also print the generated activity log (status changes, edits)",
    )

    task_comment = task_sub.add_parser(
        "comment",
        parents=[task_common],
        help="Post a comment on a task (use '-' to read the body from stdin)",
    )
    task_comment.add_argument("task_id", help="Task identifier (VIC-42) or full UUID")
    task_comment.add_argument(
        "body",
        help="Comment body (markdown). Pass '-' to read it from stdin instead.",
    )
    task_comment.add_argument(
        "--reply-to",
        metavar="COMMENT_ID",
        help=(
            "Reply to this comment. Threads are one level deep — replying to a "
            "reply lands in the same thread."
        ),
    )
    task_comment.add_argument(
        "--ask",
        action="store_true",
        help=(
            "Make the comment a question to one person: they are notified, and "
            "the task waits on them until they comment (or it leaves blocked, "
            "reaches in_review, or closes). Asks whoever started this run "
            "unless --to. Only from a session started from an agent"
        ),
    )
    task_comment.add_argument(
        "--to",
        metavar="WHO",
        help=(
            "With --ask: whom to ask, `me`, an email, a user id, or their name. "
            "Must be someone who can see the task"
        ),
    )

    task_delete = task_sub.add_parser(
        "delete", parents=[task_common], help="Delete a task"
    )
    task_delete.add_argument("task_id", help="Task identifier (VIC-42) or full UUID")
    task_delete.add_argument(
        "-y", "--yes", action="store_true", help="Skip the confirmation prompt"
    )

    # 'project' subcommand — read-only list/get of the user's projects, so the
    # ids/keys the --project flags take are discoverable (commands/project.py).
    project_parser = subparsers.add_parser(
        "project",
        help="List and inspect your projects (the keys/ids `--project` takes)",
    )
    project_sub = project_parser.add_subparsers(dest="project_command")
    project_common = argparse.ArgumentParser(add_help=False)
    project_common.add_argument(
        "--api-key",
        help="API key (defaults to VICOA_API_KEY or the stored credential)",
    )
    project_common.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help="Base URL of the Vicoa API server",
    )
    project_common.add_argument(
        "--json",
        action="store_true",
        help="Output raw JSON instead of a table",
    )
    project_ls = project_sub.add_parser(
        "ls", parents=[project_common], help="List your projects"
    )
    project_ls.add_argument(
        "--include-archived",
        dest="include_archived",
        action="store_true",
        help="Also show archived projects",
    )
    project_get = project_sub.add_parser(
        "get", parents=[project_common], help="Show one project's details"
    )
    project_get.add_argument("project", help="Project key (VIC), name, or id")

    # 'label' subcommand — the user's task-label vocabulary (commands/label.py).
    label_parser = subparsers.add_parser(
        "label",
        help="List, create, rename, and delete task labels (the names `--label` takes)",
    )
    label_sub = label_parser.add_subparsers(dest="label_command")
    label_common = argparse.ArgumentParser(add_help=False)
    label_common.add_argument(
        "--api-key",
        help="API key (defaults to VICOA_API_KEY or the stored credential)",
    )
    label_common.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help="Base URL of the Vicoa API server",
    )
    label_common.add_argument(
        "--json",
        action="store_true",
        help="Output raw JSON instead of a table",
    )
    label_sub.add_parser("ls", parents=[label_common], help="List your labels")
    label_create = label_sub.add_parser(
        "create", parents=[label_common], help="Create a label"
    )
    label_create.add_argument("name", help="Label name (unique, case-insensitive)")
    label_create.add_argument(
        "--color",
        metavar="#RRGGBB",
        help="Chip colour (default: the colour the web would pick for this name)",
    )
    label_update = label_sub.add_parser(
        "update", parents=[label_common], help="Rename or recolour a label"
    )
    label_update.add_argument("label", help="Label name (case-insensitive) or id")
    label_update.add_argument(
        "--name",
        dest="new_name",
        metavar="NEW_NAME",
        help="New name (must not clash with another label)",
    )
    label_update.add_argument("--color", metavar="#RRGGBB", help="New chip colour")
    label_delete = label_sub.add_parser(
        "delete",
        parents=[label_common],
        help="Delete labels (they come off every task that carries them)",
    )
    label_delete.add_argument(
        "labels", nargs="+", metavar="label", help="Label name or id (one or more)"
    )
    label_delete.add_argument(
        "-y", "--yes", action="store_true", help="Skip the confirmation prompt"
    )

    # 'automation' subcommand — registered from its command module so cli.py
    # stays lean (parser + handlers + builders all live in
    # commands/automation.py).
    add_automation_subparser(subparsers)

    # 'plugin' subcommand — manage machine-local plugins (themes, sidebar,
    # composer). Registered from its command module (commands/plugin.py); these
    # operate on ~/.vicoa/plugins directly, not over the network.
    add_plugin_subparser(subparsers)

    # 'provider' subcommand — add / check / manage the ACP agents this machine
    # can run (commands/provider.py). Edits ~/.vicoa/config.json directly.
    add_provider_subparser(subparsers)

    # 'worktree' subcommand — run a checkout's committed worktree.setup by hand
    # (commands/worktree.py). Machine-local: same engine and run record as the
    # daemon's automatic run, no login or daemon needed.
    add_worktree_subparser(subparsers)

    # 'session' subcommand — inspect the user's agent sessions from the backend.
    # Distinct from `vicoa ls` (local processes only): this spans every machine
    # and finished sessions, and can print a session's message transcript.
    session_parser = subparsers.add_parser(
        "session",
        help="List and inspect your agent sessions (across machines, with transcripts)",
    )
    session_sub = session_parser.add_subparsers(dest="session_command")

    # Auth/output flags shared by every session subcommand (argparse parent so
    # they work after the leaf verb, e.g. `vicoa session ls --json`).
    session_common = argparse.ArgumentParser(add_help=False)
    session_common.add_argument(
        "--api-key",
        help="API key (defaults to VICOA_API_KEY or the stored credential)",
    )
    session_common.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help="Base URL of the Vicoa API server",
    )
    session_common.add_argument(
        "--json",
        action="store_true",
        help="Output raw JSON instead of a table",
    )

    # Agents that can be spawned map to catalog ids (excludes 'amp', which the
    # spawn endpoint's catalog doesn't cover). Generic ACP agents are included.
    spawn_agent_choices = [
        "claude",
        "codex",
        "opencode",
        *GENERIC_ACP_AGENT_CHOICES,
        *PI_FAMILY_AGENT_CHOICES,
        *ANTIGRAVITY_AGENT_CHOICES,
    ]
    session_start = session_sub.add_parser(
        "start",
        parents=[session_common],
        help="Start a new session on a machine (like the desktop 'New Session')",
    )
    session_start.add_argument(
        "--machine",
        metavar="ID|NAME",
        help="Target machine: id, or a display-name/hostname substring "
        "(`--list-machines` to see them). Defaults to this host's daemon.",
    )
    session_start.add_argument(
        "--dir",
        metavar="PATH",
        help=(
            "Directory on the target machine to start the session in. A "
            "relative path (e.g. `.`) resolves against the current directory "
            "when the session runs on this machine"
        ),
    )
    session_start.add_argument(
        "--allow-offline",
        action="store_true",
        dest="allow_offline",
        help="Queue the request even if the target daemon looks offline "
        "(it runs when the daemon next reconnects)",
    )
    session_start.add_argument(
        "--agent",
        choices=spawn_agent_choices,
        default=None,
        help="Agent to run (default: claude); also filters --list-models",
    )
    session_start.add_argument(
        "--agent-profile",
        dest="agent_profile",
        metavar="NAME",
        help=(
            "Start from a saved agent (`vicoa agent ls`). Supplies the provider, "
            "model, config and instructions; any explicit flag below still wins."
        ),
    )
    session_start.add_argument(
        "--model",
        help="Model slug (`--list-models` to see options per agent)",
    )
    session_start.add_argument(
        "--effort",
        help=(
            "Effort — codex reasoning_effort, other agents thinking_effort "
            "(`--list-models --machine` lists each model's)"
        ),
    )
    session_start.add_argument(
        "--permission-mode",
        dest="permission_mode",
        help=(
            "Permission mode (claude/codex/ACP agents; `--list-models --machine` "
            "lists what Codex takes there)"
        ),
    )
    session_start.add_argument(
        "--opencode-mode",
        dest="opencode_mode",
        help="OpenCode agent mode (build|plan)",
    )
    session_start.add_argument(
        "--prompt",
        help=(
            "Optional first user message; omit to start the session blank. `-` "
            "reads it from standard input"
        ),
    )
    session_start.add_argument(
        "--worktree",
        nargs="?",
        const="",
        metavar="NAME",
        help=(
            "Start in a new git worktree of --dir's repository, on a new branch "
            "(NAME, else one is made up)"
        ),
    )
    session_start.add_argument(
        "--detached",
        action="store_true",
        help=(
            "Inside a session: start an independent one. By default the new "
            "session is told to report back to the one that started it"
        ),
    )
    session_start.add_argument("--name", help="Name for the new session")
    session_start.add_argument(
        "--task",
        metavar="TASK_ID",
        help="Link the new session to this task (full UUID from `vicoa task ls`)",
    )
    session_start.add_argument(
        "--wait",
        action="store_true",
        help="Poll until the session leaves STARTING (needs the daemon online)",
    )
    session_start.add_argument(
        "--wait-timeout",
        dest="wait_timeout",
        type=float,
        default=60.0,
        metavar="SECS",
        help="Seconds to wait with --wait (default 60)",
    )
    session_start.add_argument(
        "--list-machines",
        action="store_true",
        dest="list_machines",
        help="List your registered machines and exit",
    )
    session_start.add_argument(
        "--list-models",
        action="store_true",
        dest="list_models",
        help="List agents/models/efforts/modes (optionally filtered by --agent) and "
        "exit; with --machine, that machine's own models and each one's efforts",
    )

    session_ls = session_sub.add_parser(
        "ls", parents=[session_common], help="List your agent sessions"
    )
    session_ls.add_argument(
        "--active",
        action="store_true",
        help="Only sessions that are still running",
    )
    session_ls.add_argument(
        "--started-by",
        dest="started_by",
        metavar="ID|me",
        help="Only sessions that session started (`me`: the one this runs in)",
    )
    session_ls.add_argument(
        "--rate-limited",
        action="store_true",
        dest="rate_limited",
        help="Only sessions currently blocked by a rate limit (adds a RESET column)",
    )
    session_ls.add_argument(
        "--since",
        metavar="WHEN",
        help=(
            "Only sessions started at or after WHEN: a date (2026-09-20 = local "
            "midnight), a datetime (2026-09-20T14:30, local unless it carries an "
            "offset or Z), today, yesterday, or an age like 30m / 24h / 7d / 2w"
        ),
    )
    session_ls.add_argument(
        "--until",
        metavar="WHEN",
        help=(
            "Only sessions started before WHEN (same forms as --since); a bare "
            "date or today/yesterday includes that whole day"
        ),
    )
    session_ls.add_argument(
        "--limit",
        type=int,
        default=50,
        metavar="N",
        help="Max sessions to list (1-100, default 50)",
    )
    session_ls.add_argument(
        "--offset",
        type=int,
        default=0,
        metavar="N",
        help="Skip the newest N sessions (page through with --limit; "
        "`--json` reports total/has_more)",
    )
    # Agents whose own sessions `--local` / `import` can read (a registry in
    # vicoa.local_sessions; cheap to import, the readers load on first use).
    from vicoa.local_sessions import SUPPORTED_AGENTS as local_session_agents

    session_ls.add_argument(
        "--local",
        action="store_true",
        help=(
            "List the sessions agents keep on this computer instead, including "
            "ones started outside Vicoa (a terminal, a desktop app, an editor)"
        ),
    )
    session_ls.add_argument(
        "--agent",
        dest="local_agent",
        choices=list(local_session_agents),
        help="With --local: only this agent's sessions",
    )
    session_ls.add_argument(
        "--dir",
        metavar="PATH",
        help="With --local: only sessions in this folder or below it",
    )
    session_ls.add_argument(
        "--scripted",
        action="store_true",
        help="With --local: also list sessions run by scripts and SDKs",
    )

    session_import = session_sub.add_parser(
        "import",
        parents=[session_common],
        help=(
            "Bring sessions started outside Vicoa into Vicoa, with their history "
            "(ids from `vicoa session ls --local`); again, to bring in what is new"
        ),
    )
    session_import.add_argument(
        "native_ids",
        nargs="+",
        metavar="ID",
        help="The agent's own session id, as `vicoa session ls --local` prints it",
    )
    session_import.add_argument(
        "--agent",
        dest="import_agent",
        choices=list(local_session_agents),
        help="Whose session it is (default: detected from the id)",
    )

    session_get = session_sub.add_parser(
        "get",
        parents=[session_common],
        help="Show a session's details and message transcript",
    )
    session_get.add_argument(
        "session_id",
        help="Full session id (from `vicoa ls` / `vicoa session ls`)",
    )
    session_get.add_argument(
        "--limit",
        type=int,
        default=50,
        metavar="N",
        help="Number of most-recent messages to show (default 50; ignored with --all)",
    )
    session_get.add_argument(
        "--all",
        action="store_true",
        dest="all_messages",
        help="Show the full transcript instead of the most-recent --limit",
    )
    # Transcript verbosity — all opt-in; the default view is a clean chat log
    # (tool names shown, but no timestamps, emails, control messages, or tool
    # payloads). Tool-use lines themselves always appear.
    session_get.add_argument(
        "--timestamps",
        action="store_true",
        help="Show a timestamp on each message",
    )
    session_get.add_argument(
        "--emails",
        action="store_true",
        help="Show the sender's email on user messages",
    )
    session_get.add_argument(
        "--control",
        action="store_true",
        dest="show_control",
        help="Include in-band control messages (hidden by default)",
    )
    session_get.add_argument(
        "--tool-content",
        action="store_true",
        dest="tool_content",
        help="Include tool-use payloads/diffs (hidden by default; names always show)",
    )
    session_get.add_argument(
        "--full",
        action="store_true",
        help="Show everything: timestamps, emails, control messages, tool payloads",
    )
    session_get.add_argument(
        "--role",
        choices=["user", "agent"],
        help=(
            "Show only messages from this sender (default: both). "
            "--limit counts all senders before this filter, so pair with --all"
        ),
    )

    session_update = session_sub.add_parser(
        "update",
        parents=[session_common],
        help=(
            "Set a session's title, link it to a task, move it to a worktree, "
            "or file it under another project"
        ),
    )
    session_update.add_argument(
        "session_id",
        help="Full session id (from `vicoa session ls`)",
    )
    session_update.add_argument(
        "--title", help="New session title (renames the session)"
    )
    session_update.add_argument(
        "--task",
        metavar="TASK_ID",
        help="Link the session to this task (full UUID from `vicoa task ls`)",
    )
    session_update.add_argument(
        "--unlink-task",
        action="store_true",
        help="Clear the session's task link",
    )
    session_update.add_argument(
        "--worktree",
        metavar="BRANCH",
        help=(
            "File the session under the checkout of its repo that has BRANCH "
            "checked out — a linked worktree, or the main checkout's branch to "
            "move it back. With --project, the repo is that project's folder "
            "on this machine instead of the session's own. Resolved with git on "
            "this machine, so run it where the session lives. The agent keeps "
            "running where it is; the sidebar group and the next resume follow "
            "the new folder."
        ),
    )
    session_update.add_argument(
        "--project",
        metavar="PROJECT",
        help=(
            f"File the session under this project — {_PROJECT_HELP}. Alone, "
            "only the grouping changes: the folder, the running agent and the "
            "next resume stay where they are. With --worktree, BRANCH is looked "
            "up in this project's folder on this machine (for a session started "
            "in another repo), and both apply or neither does"
        ),
    )

    session_message = session_sub.add_parser(
        "message",
        parents=[session_common],
        help="Send a message into a session (delivered to the running agent)",
    )
    session_message.add_argument(
        "session_id",
        help="Full session id (from `vicoa session ls`)",
    )
    session_message.add_argument(
        "text",
        help="Message text to send to the agent; `-` reads it from standard input",
    )
    session_message.add_argument(
        "--answer",
        metavar="PROMPT_ID",
        help=(
            "Answer that session's open prompt or question: the text is the "
            "option to choose. Refused once the prompt is no longer open"
        ),
    )
    session_message.add_argument(
        "--as-user",
        action="store_true",
        dest="as_user",
        help=(
            "Inside a session: send it as the user. By default the message says "
            "which session wrote it"
        ),
    )

    session_continue = session_sub.add_parser(
        "continue",
        parents=[session_common],
        help="Send 'continue' to a session (e.g. after a rate-limit window resets)",
    )
    session_continue.add_argument(
        "session_id",
        help="Full session id (from `vicoa session ls`)",
    )

    session_archive = session_sub.add_parser(
        "archive",
        parents=[session_common],
        help="Archive sessions, as the app's Archive does",
        description=(
            "Archives each session given, the same as Archive in the app, so it "
            "leaves the list of open sessions. A task linked to a session is "
            "left as it is. Reports every session and "
            "exits 1 if any could not be archived. An agent naming its own "
            "session ($VICOA_AGENT_INSTANCE_ID) gets it archived when its "
            "current turn ends, so its last reply still reaches the chat; a "
            "message from the user before then cancels that. To archive a "
            "worktree's sessions and remove the worktree in one go, use "
            "`vicoa worktree remove`."
        ),
    )
    session_archive.add_argument(
        "session_ids",
        nargs="+",
        metavar="session_id",
        help="Full session id(s) (from `vicoa session ls`)",
    )

    session_share = session_sub.add_parser(
        "share",
        parents=[session_common],
        help="Create a public link to a session and print its URL "
        "(e.g. to attach the session to a PR)",
    )
    session_share.add_argument(
        "session_id",
        nargs="?",
        help="Full session id; defaults to the session this runs in "
        "(VICOA_AGENT_INSTANCE_ID)",
    )
    session_share.add_argument(
        "--audience",
        choices=["public", "authenticated"],
        default="public",
        help="Who can open the link: anyone (default) or signed-in Vicoa users",
    )
    session_share.add_argument(
        "--expires",
        type=int,
        metavar="DAYS",
        help="Expire the link after DAYS (1-365; default: never)",
    )
    session_share.add_argument(
        "--show-owner",
        dest="show_owner",
        action="store_true",
        help="Show your name and avatar on the shared page (hidden by default)",
    )
    session_share.add_argument(
        "--show-branch",
        dest="show_branch",
        action="store_true",
        help="Show the git branch/worktree on the shared page (hidden by default)",
    )
    session_share.add_argument(
        "--new",
        action="store_true",
        help="Always mint a new link, even if an equivalent live one exists",
    )
    session_share.add_argument(
        "--list",
        action="store_true",
        help="List the session's live links instead of creating one",
    )
    session_share.add_argument(
        "--web-url",
        dest="web_url",
        metavar="URL",
        help="Web app origin for the printed URL (default: VICOA_AUTH_URL / vicoa.ai)",
    )

    session_unshare = session_sub.add_parser(
        "unshare",
        parents=[session_common],
        help="Revoke a session's share link(s)",
    )
    session_unshare.add_argument(
        "session_id",
        nargs="?",
        help="Full session id; defaults to the session this runs in",
    )
    session_unshare.add_argument(
        "--link",
        metavar="LINK_ID",
        help="Revoke this link (its id from `session share --list`)",
    )
    session_unshare.add_argument(
        "--all",
        action="store_true",
        help="Revoke every live link on the session",
    )
    session_unshare.add_argument(
        "--web-url",
        dest="web_url",
        metavar="URL",
        help="Web app origin for listed URLs (default: VICOA_AUTH_URL / vicoa.ai)",
    )

    # 'claude' subcommand
    claude_parser = subparsers.add_parser(
        "claude",
        help="Run Claude Code agent",
    )
    add_runner_arguments(claude_parser)

    # 'codex' subcommand: kept only so `vicoa codex` explains where Codex went
    # (run_agent_default prints the pointer to the app / `session start`).
    codex_parser = subparsers.add_parser(
        "codex",
        help="No longer supported; start Codex from the Vicoa app",
    )
    add_runner_arguments(codex_parser)

    # 'opencode' subcommand
    opencode_parser = subparsers.add_parser(
        "opencode",
        help="Run OpenCode agent",
    )
    add_runner_arguments(opencode_parser)
    opencode_parser.add_argument(
        "--model",
        help="Model override (e.g., 'anthropic/claude-sonnet-4')",
    )
    opencode_parser.add_argument(
        "--project-path",
        help="Project directory path (defaults to current directory)",
    )
    opencode_parser.add_argument(
        "--upgrade",
        action="store_true",
        help="Clear the cached Vicoa plugin so OpenCode re-fetches the latest version on next run",
    )

    # Parse arguments
    listed = [name for name in subparsers.choices if name != "headless"]
    subparsers.metavar = "{" + ",".join(listed) + "}"

    args, unknown_args = parser.parse_known_args()

    # Handle setting default agent before any further processing
    if getattr(args, "set_default", None) is not None:
        desired: str
        used_paired_form = args.set_default == "__USE_AGENT__"
        if used_paired_form:
            desired = getattr(args, "agent", "claude").lower()
        else:
            desired = str(args.set_default).lower()
        if desired not in AGENT_CHOICES:
            print(
                f"Invalid agent '{desired}'. Valid options: {', '.join(AGENT_CHOICES)}"
            )
            sys.exit(2)
        save_user_config({"default_agent": desired})
        print(f"✓ Default agent set to '{desired}'.")
        # Paired form (--agent X --set-default) continues to launch the agent
        # Standalone form (--set-default X) exits immediately
        if not used_paired_form:
            sys.exit(0)

    # Handle version flag
    if args.version:
        print(f"vicoa version {get_current_version()}")
        sys.exit(0)

    # Handle auth flag
    if args.auth or args.reauth:
        try:
            if args.reauth:
                print("Reconnecting Vicoa CLI...")
            else:
                print("Starting Vicoa CLI connection...")
            api_key = authenticate_via_browser(args.auth_url)
            save_api_key(api_key, getattr(args, "base_url", None) or DEFAULT_API_URL)
            print("Vicoa CLI connected. API key saved.")
            sys.exit(0)
        except Exception as e:
            print(f"Authentication failed: {str(e)}")
            sys.exit(1)

    # If user did not explicitly specify --agent, honor stored default
    provided_agent_flag = any(
        a == "--agent" or a.startswith("--agent=") for a in sys.argv[1:]
    )
    if not provided_agent_flag:
        cfg = load_user_config()
        default_agent = cfg.get("default_agent")
        if isinstance(default_agent, str) and default_agent in AGENT_CHOICES:
            args.agent = default_agent
            args.agent_from_default = True

    if args.command == "claude":
        args.agent = "claude"

    if args.command == "codex":
        args.agent = "codex"

    if args.command == "opencode":
        args.agent = "opencode"

    # Check for updates. Not for `headless`: that is an agent session the
    # daemon launches in the background, nobody reads its banner, and the
    # registry request (up to 2s) would sit in front of every session start.
    if args.command != "headless":
        check_for_updates()

    # Handle subcommands
    if args.command == "mcp":
        cmd_mcp(args)
    elif args.command == "headless":
        cmd_headless(args, unknown_args)
    elif args.command == "daemon":
        cmd_machine_daemon(args)
    elif args.command == "ls":
        cmd_ls(args)
    elif args.command == "stop":
        cmd_stop(args)
    elif args.command == "disconnect":
        # Daemon-only alias for backwards compat with the pre-subcommand
        # `vicoa stop` / `vicoa disconnect` behavior.
        args.target = "daemon"
        args.agent = None
        args.yes = False
        cmd_stop(args)
    elif args.command == "agent":
        sys.exit(run_agent_command(args))
    elif args.command == "task":
        sys.exit(run_task_command(args))
    elif args.command == "project":
        sys.exit(run_project_command(args))
    elif args.command == "label":
        sys.exit(run_label_command(args))
    elif args.command == "automation":
        sys.exit(run_automation_command(args))
    elif args.command == "session":
        sys.exit(run_session_command(args))
    elif args.command == "plugin":
        sys.exit(run_plugin_command(args))
    elif args.command == "worktree":
        sys.exit(run_worktree_command(args))
    elif args.command == "provider":
        sys.exit(run_provider_command(args))
    elif args.command in {"claude", "codex", "opencode"}:
        run_agent_default(args, unknown_args)
    else:
        # On Windows, the interactive agent is unsupported; run daemon instead.
        if platform.system() == "Windows":
            cmd_machine_daemon(args)
            return
        # Default behavior: run agent locally without relay
        run_agent_default(args, unknown_args)


if __name__ == "__main__":
    main()
