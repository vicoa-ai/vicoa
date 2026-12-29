"""``vicoa upgrade``, and the offer to upgrade when ``vicoa`` starts.

The upgrade runs whatever installed this copy (see :mod:`vicoa.installation`).
It never runs ``sudo``: an npm copy only root can replace is swapped for one in
the user's home folder.

On macOS and Linux a package manager replaces this very program while it runs,
so everything needed afterwards is imported up front.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import NoReturn

import requests

from vicoa import credentials_state, menu
from vicoa.installation import (
    INSTALL_PS1,
    INSTALL_URL,
    Installation,
    current_installation,
    upgrade_command,
)
from vicoa.machine_daemon import (
    _read_process_command,
    ensure_background_daemon_running,
    list_running_daemons,
    stop_background_daemon,
)
from vicoa.updates import (
    Update,
    available_update,
    fetch_latest_version,
    is_newer,
    print_notice,
    skip_version,
)

CHANGELOG_URL = "https://vicoa.ai/docs/changelog/vicoa-cli"
PROMPT_SECONDS = 10


class UpgradeFailed(Exception):
    pass


def _child_env() -> dict[str, str]:
    """This process's environment, without what a packaged build added to it."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("_PYI_")}
    if getattr(sys, "frozen", False):
        # PyInstaller points this at the libraries in our own bundle, which curl
        # and node would then load instead of the system's.
        original = env.pop("LD_LIBRARY_PATH_ORIG", None)
        env.pop("LD_LIBRARY_PATH", None)
        if original:
            env["LD_LIBRARY_PATH"] = original
    if os.name == "nt":
        # Under PowerShell 7 this lists its modules, which Windows PowerShell
        # can't load. Without it Windows PowerShell uses its own.
        env = {k: v for k, v in env.items() if k.upper() != "PSMODULEPATH"}
    return env


def _run(command: list[str], *, stdin: str | None = None, **env: str) -> None:
    try:
        result = subprocess.run(
            command, input=stdin, text=True, env={**_child_env(), **env}
        )
    except OSError as exc:
        raise UpgradeFailed(f"{command[0]} could not be started: {exc}") from exc
    if result.returncode != 0:
        raise UpgradeFailed(f"{command[0]} stopped with an error (see above)")


def _run_install_script(root: Path, version: str) -> list[str]:
    env = {"VICOA_INSTALL_DIR": str(root), "VICOA_VERSION": version}
    if os.name == "nt":
        shell = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass"]
        _run([*shell, "-Command", INSTALL_PS1], **env)
        return [str(root / "runtime" / version / "vicoa.exe")]
    try:
        response = requests.get(f"{INSTALL_URL}/install.sh", timeout=30)
        response.raise_for_status()
    except requests.RequestException as exc:
        raise UpgradeFailed(f"the installer could not be downloaded: {exc}") from exc
    _run(["sh"], stdin=response.content.decode("utf-8"), **env)
    return [str(root / "runtime" / version / "vicoa")]


def _run_package_manager(installation: Installation) -> list[str]:
    command = (upgrade_command(installation) or "").split()
    if installation.method == "pip":
        command = [sys.executable, "-m", "pip", "install", "--upgrade", "vicoa"]
    program = shutil.which(command[0])
    if program is None:
        raise UpgradeFailed(f"{command[0]} is not on your PATH")
    command[0] = program

    modules = installation.node_modules
    if installation.method == "npm" and modules and modules.parent.name == "lib":
        # The npm on the PATH can belong to another Node.js than this copy.
        command += ["--prefix", str(modules.parent.parent)]
    _run(command)

    if installation.method in ("uv", "pipx", "pip"):
        return [sys.executable, "-m", "vicoa.cli"]
    if installation.executable.is_file():
        return [str(installation.executable)]
    return [shutil.which("vicoa") or "vicoa"]


def _installed_version(vicoa: list[str]) -> str:
    try:
        result = subprocess.run(
            [*vicoa, "--version"],
            capture_output=True,
            text=True,
            timeout=60,
            env=_new_version_env(),
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise UpgradeFailed(f"the new version does not start: {exc}") from exc
    match = re.search(r"\d+\.\d+\.\d+\S*", result.stdout)
    if result.returncode != 0 or match is None:
        said = (result.stderr or result.stdout).strip()
        raise UpgradeFailed(f"the new version does not start: {said}")
    return match.group()


def _new_version_env() -> dict[str, str]:
    # Tells a PyInstaller build that it isn't a child process of this one.
    return {**_child_env(), "PYINSTALLER_RESET_ENVIRONMENT": "1"}


def install_update(update: Update) -> list[str]:
    """Install ``update.latest`` and return the command that runs it."""
    installation = update.installation
    if installation.npm_needs_root:
        home = os.environ.get("VICOA_INSTALL_DIR") or Path.home() / ".vicoa"
        vicoa = _run_install_script(Path(home), update.latest)
    elif installation.method == "script":
        # <root>/runtime/<version>/vicoa
        root = installation.executable.parents[2]
        vicoa = _run_install_script(root, update.latest)
    else:
        vicoa = _run_package_manager(installation)

    installed = _installed_version(vicoa)
    if is_newer(update.latest, installed):
        raise UpgradeFailed(f"vicoa is still {installed}")
    print(f"\n✓ vicoa {installed} is installed.")
    return vicoa


def _runs_in_a_terminal(pid: int) -> bool:
    if os.name == "nt":
        return False
    result = subprocess.run(
        ["ps", "-p", str(pid), "-o", "tty="], capture_output=True, text=True
    )
    return result.stdout.strip() not in ("", "?", "??")


def _restart_daemons(vicoa: list[str], *, assume_yes: bool) -> None:
    """Move the daemons that ``vicoa`` started by itself to the new version, and
    name the ones only the user can restart."""
    for base_url, pid in list_running_daemons():
        words = (_read_process_command(pid) or "").split()
        if "--local-listener" in words:
            continue  # the desktop app's, which it updates and restarts
        api_key = credentials_state.load_api_key(base_url)
        if "--api-key" not in words or _runs_in_a_terminal(pid) or api_key is None:
            print(
                f"The daemon for {base_url} (pid {pid}) still runs the old version. "
                "Restart it where you started it."
            )
            continue
        if not assume_yes:
            print(
                f"The daemon for {base_url} still runs the old version. Restart it? "
                "Your sessions keep running."
            )
            if not menu.can_ask() or menu.choose(["Yes", "No"]) != 0:
                print("Left as it is. To restart it: vicoa stop daemon, then vicoa.")
                continue
        stopped, message = stop_background_daemon(base_url=base_url)
        if not stopped:
            print(f"The daemon was not restarted: {message}")
            continue
        ensure_background_daemon_running(
            api_key=api_key, base_url=base_url, vicoa=vicoa
        )
        print("✓ Daemon restarted.")


def run_upgrade_command(args, current: str) -> int:
    installation = current_installation()
    if installation.method == "desktop":
        print("This vicoa is part of the Vicoa app and updates with it.")
        return 0
    if installation.method == "source":
        print("This vicoa runs from a source checkout. Update it with git.")
        return 1

    try:
        latest = fetch_latest_version(installation, timeout=15)
    except (requests.RequestException, ValueError, KeyError) as exc:
        print(f"Couldn't check for a new version: {exc}", file=sys.stderr)
        return 1
    if not is_newer(latest, current):
        print(f"vicoa {current} is the latest version.")
        return 0

    if not installation.can_upgrade_itself:
        print(f"vicoa {latest} is out (you have {current}). To upgrade, run:")
        if os.name == "nt":
            print("  vicoa stop daemon")
        print(f"  {upgrade_command(installation)}")
        return 1

    print(f"Upgrading vicoa {current} → {latest}")
    if installation.npm_needs_root and not args.yes:
        print(
            f"npm can't write to {installation.node_modules} without sudo.\n"
            "Install vicoa in your home folder instead?"
        )
        if not menu.can_ask() or menu.choose(["Yes", "No"]) != 0:
            print(
                "Nothing was changed. Run `vicoa upgrade --yes` for that, or keep "
                "using npm:\n  sudo npm install -g @vicoa/cli@latest"
            )
            return 1

    try:
        vicoa = install_update(Update(installation, current, latest))
    except UpgradeFailed as exc:
        print(f"\nThe upgrade failed: {exc}.", file=sys.stderr)
        return 1
    _restart_daemons(vicoa, assume_yes=args.yes)
    return 0


def _continue_as(vicoa: list[str]) -> NoReturn:
    """Carry on with the command that was typed, on the new version."""
    command = [*vicoa, *sys.argv[1:]]
    sys.stdout.flush()
    if os.name != "nt":
        os.execve(command[0], command, _new_version_env())
    # Windows can't replace a running process, so this one waits for the new one.
    process = subprocess.Popen(command, env=_new_version_env())
    while True:
        try:
            sys.exit(process.wait())
        except KeyboardInterrupt:
            continue  # Ctrl-C reaches the new one too, which decides what it means


def offer_update(current: str, *, starts_daemon: bool) -> None:
    """Ask whether to upgrade before a command that keeps running starts.

    Skips by itself after a while, so a daemon started with nobody at the
    terminal (tmux after a reboot) still comes up.
    """
    update = available_update(current)
    if update is None:
        return
    installation = update.installation
    # An agent running in a terminal of its own shouldn't change its host's CLI.
    in_session = bool(os.environ.get("VICOA_AGENT_INSTANCE_ID"))
    if in_session or not installation.can_upgrade_itself or not menu.can_ask():
        print_notice(update)
        return

    how = (
        "installs into your home folder, no sudo"
        if installation.npm_needs_root
        else f"runs {upgrade_command(installation)}"
    )
    print(f"\n✨ Update available: {current} → {update.latest}")
    print(f"   What's new: {CHANGELOG_URL}\n")
    choice = menu.choose(
        [f"1. Update now ({how})", "2. Skip", "3. Skip until next version"],
        hint=f"Enter to choose, Esc to skip. Skips by itself in {PROMPT_SECONDS} seconds.",
        timeout=PROMPT_SECONDS,
    )
    if choice == 2:
        skip_version(update.latest)
    if choice != 0:
        return

    try:
        vicoa = install_update(update)
    except UpgradeFailed as exc:
        print(f"\nThe upgrade failed: {exc}. Starting {current}.\n", file=sys.stderr)
        return
    if not starts_daemon:
        _restart_daemons(vicoa, assume_yes=False)
    _continue_as(vicoa)
