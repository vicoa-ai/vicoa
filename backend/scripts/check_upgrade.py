"""Upgrade a packaged ``vicoa`` for real and check what comes out.

A packaged build replaces the program that is running, which no unit test
reaches. Takes a build whose version is lower than the published one, installs it
in throwaway folders, upgrades it to the published version (downloaded), and
watches which version then talks to a stand-in server.

    python scripts/check_upgrade.py pyinstaller/dist/vicoa

Needs ``pywinpty`` on Windows. There install.ps1 changes the user PATH, so run it
on a CI machine. The npm checks are left out when there is no npm.
"""

from __future__ import annotations

import http.server
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Protocol

WINDOWS = sys.platform == "win32"
EXE = "vicoa.exe" if WINDOWS else "vicoa"
INSTALLERS = Path(__file__).resolve().parents[2] / "apps/web/public"

failed = False
# (version, "/path") of every request a daemon made.
requests_seen: list[tuple[str, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    global failed
    print(f"{'ok   ' if ok else 'FAIL '} {name}", flush=True)
    if not ok:
        failed = True
        print("      " + detail.strip().replace("\n", "\n      "), flush=True)


class StandInServer(http.server.SimpleHTTPRequestHandler):
    """Serves the installers, and answers a daemon just enough to keep it up."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, directory=str(INSTALLERS), **kwargs)

    def handle(self) -> None:
        try:
            super().handle()
        except ConnectionResetError:
            pass  # Windows reports a daemon that was stopped this way.

    def log_message(self, format: str, *args) -> None:
        pass

    def do_POST(self) -> None:
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        requests_seen.append((self.headers.get("X-CLI-Version", ""), self.path))
        body = json.dumps({"machine_id": "m1", "display_name": "check"}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def registered_versions() -> list[str]:
    return [v for v, path in requests_seen if path.endswith("/register")]


def wait_for(what: Callable[[], bool], seconds: float) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if what():
            return True
        time.sleep(0.2)
    return what()


class Terminal(Protocol):
    def output(self) -> str: ...
    def press(self, keys: str) -> None: ...
    def close(self) -> None: ...


def open_terminal(command: list[str], env: dict[str, str]) -> Terminal:
    seen: list[str] = []

    def collect(read: Callable[[], str]) -> None:
        while True:
            try:
                text = read()
            except (OSError, EOFError):
                return
            if not text:
                return
            seen.append(text)

    if WINDOWS:
        from winpty import PtyProcess  # pyright: ignore[reportMissingImports]

        process = PtyProcess.spawn(command, env=env, dimensions=(40, 160))
        read, press = process.read, process.write

        def close() -> None:
            process.terminate(force=True)
    else:
        import pty
        import signal

        pid, fd = pty.fork()
        if pid == 0:
            os.execve(command[0], command, env)

        def read() -> str:
            return os.read(fd, 4096).decode("utf-8", "replace")

        def press(keys: str) -> None:
            os.write(fd, keys.encode())

        def close() -> None:
            os.killpg(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
            os.close(fd)

    threading.Thread(target=collect, args=(read,), daemon=True).start()

    class _Terminal:
        def output(self) -> str:
            return re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", "".join(seen))

        def press(self, keys: str) -> None:
            press(keys)

        def close(self) -> None:
            close()

    return _Terminal()


def main() -> int:
    build = Path(sys.argv[1]).resolve()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), StandInServer)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}"

    work = Path(tempfile.mkdtemp(prefix="vicoa-upgrade-"))
    kept = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("VICOA_") and k not in ("CI", "PYTHONPATH")
    }

    def run(command: list[str], env: dict[str, str]) -> tuple[int, str]:
        result = subprocess.run(
            command,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=180,
        )
        return result.returncode, result.stdout.decode("utf-8", "replace")

    def script_install(name: str) -> tuple[Path, dict[str, str]]:
        """The old build as install.sh leaves it, in a home folder of its own."""
        home = work / name
        root = home / ".vicoa"
        shutil.copytree(build, root / "runtime/old", symlinks=True)
        # Already signed in, so that `vicoa daemon` doesn't open a browser.
        env = {
            **kept,
            "HOME": str(home),
            "USERPROFILE": str(home),
            "PYTHONIOENCODING": "utf-8",
            "VICOA_INSTALL_URL": url,
            "VICOA_NO_MODIFY_PATH": "1",
            "VICOA_API_KEY": "check",
        }
        return root, env

    daemon = ["daemon", "--api-key", "check", "--base-url", url]

    # 1. `vicoa upgrade`
    root, env = script_install("command")
    old = str(root / "runtime/old" / EXE)
    old_version = run([old, "--version"], env)[1].split()[-1]
    files = sum(1 for _ in (root / "runtime/old").rglob("*"))
    code, said = run([old, "upgrade"], env)
    installed = sorted(p for p in (root / "runtime").iterdir() if p.name[0].isdigit())
    new_version = installed[-1].name if installed else ""
    print(f"      {old_version} -> {new_version}")
    check("vicoa upgrade installs the published version", code == 0, said)
    check("and says so", f"vicoa {new_version} is installed" in said, said)
    left = sum(1 for _ in (root / "runtime/old").rglob("*"))
    check("and leaves the running version whole", left == files, f"{left} of {files}")
    new = str(root / "runtime" / new_version / EXE)
    said = run([new, "--version"], env)[1]
    check("the new version starts", said.split()[-1:] == [new_version], said)

    # 2. The offer, answered with Enter.
    root, env = script_install("enter")
    terminal = open_terminal([str(root / "runtime/old" / EXE), *daemon], env)
    asked = wait_for(lambda: "3. Skip until next version" in terminal.output(), 60)
    check("vicoa daemon offers the upgrade", asked, terminal.output())
    requests_seen.clear()
    terminal.press("\r")
    up = wait_for(lambda: new_version in registered_versions(), 120)
    check("Enter upgrades and carries on as the new daemon", up, terminal.output())
    check("the old one never started", old_version not in registered_versions())
    terminal.close()

    # 3. The offer, left alone and then skipped with Esc.
    root, env = script_install("nobody")
    command = [str(root / "runtime/old" / EXE), *daemon]
    requests_seen.clear()
    terminal = open_terminal(command, env)
    up = wait_for(lambda: old_version in registered_versions(), 60)
    offered = "Update now" in terminal.output()
    check(
        "with nobody there the daemon starts by itself",
        up and offered,
        terminal.output(),
    )
    terminal.close()
    requests_seen.clear()
    terminal = open_terminal(command, env)
    wait_for(lambda: "3. Skip until next version" in terminal.output(), 60)
    pressed = time.monotonic()
    terminal.press("\x1b")
    up = wait_for(lambda: old_version in registered_versions(), 60)
    quick = time.monotonic() - pressed < 9
    check("Esc starts it at once", up and quick, terminal.output())
    terminal.close()

    # 4. A copy installed by npm, which npm has to replace while it runs.
    npm = shutil.which("npm")
    if npm:
        prefix = work / "npm"
        _, env = script_install("npm-home")
        run([npm, "install", "-g", "--prefix", str(prefix), "@vicoa/cli@latest"], env)
        # Not <prefix>/bin/vicoa, which is npm's link to the launcher.
        binary = next(p for p in prefix.rglob(f"bin/{EXE}") if not p.is_symlink())
        shutil.rmtree(binary.parent)
        shutil.copytree(build, binary.parent, symlinks=True)
        code, said = run([str(binary), "upgrade"], env)
        if WINDOWS:
            check(
                "npm on Windows: names the command to run",
                code == 1 and "npm install -g @vicoa/cli@latest" in said,
                said,
            )
        else:
            check("npm: replaced by npm", code == 0 and "is installed" in said, said)
            check(
                "npm: the same path runs the new version",
                new_version in run([str(binary), "--version"], env)[1],
            )

    # 5. A daemon in the background, moved to the new version. The signed-in
    # server is this check's own, so no other daemon on the machine is touched.
    root, env = script_install("background")
    (root / "credentials.json").write_text(
        json.dumps({"keys": {url: {"write_key": "check"}}})
    )
    old = str(root / "runtime/old" / EXE)
    requests_seen.clear()
    background = subprocess.Popen(
        [old, *daemon],
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    up = wait_for(lambda: old_version in registered_versions(), 60)
    check("a background daemon runs the old version", up)
    # Reaped as it exits: nobody else would, and it would look alive.
    threading.Thread(target=background.wait, daemon=True).start()
    code, said = run([old, "upgrade", "--yes"], env)
    up = wait_for(lambda: new_version in registered_versions(), 60)
    check("vicoa upgrade --yes restarts it on the new one", code == 0 and up, said)
    check("and the old one is gone", background.poll() is not None, said)
    state = json.loads((root / "daemon_state.json").read_text())
    for entry in state["daemons"].values():
        os.kill(entry["daemon_pid"], 15)

    server.shutdown()
    # A program that has just been stopped can hold its files for a moment.
    shutil.rmtree(work, ignore_errors=True)
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
