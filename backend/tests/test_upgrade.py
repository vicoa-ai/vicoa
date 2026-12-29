"""``vicoa upgrade`` and the offer to upgrade at start."""

from __future__ import annotations

import os
import subprocess
import sys
from argparse import Namespace
from pathlib import Path
from types import SimpleNamespace

import pytest

from vicoa import machine_daemon
from vicoa.commands import upgrade
from vicoa.installation import Installation, InstallMethod
from vicoa.updates import Update

pytestmark = pytest.mark.skipif(os.name == "nt", reason="runs shell scripts")

NEW = "1.10.16"


def _fake_vicoa(path: Path, version: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f'#!/bin/sh\necho "vicoa version {version}"\n')
    path.chmod(0o755)
    return path


def _update(installation: Installation) -> Update:
    return Update(installation, "1.10.0", NEW)


def _script(monkeypatch: pytest.MonkeyPatch, text: str) -> None:
    monkeypatch.setattr(
        upgrade.requests,
        "get",
        lambda url, timeout: SimpleNamespace(
            content=text.encode(), raise_for_status=lambda: None
        ),
    )


INSTALLS = """
dir="$VICOA_INSTALL_DIR/runtime/$VICOA_VERSION"
mkdir -p "$dir"
printf '#!/bin/sh\\necho "vicoa version %s"\\n' "$VICOA_VERSION" > "$dir/vicoa"
chmod +x "$dir/vicoa"
"""


def test_script_install_is_upgraded_in_its_own_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _script(monkeypatch, INSTALLS)
    running = _fake_vicoa(tmp_path / "root/runtime/1.10.0/vicoa", "1.10.0")

    vicoa = upgrade.install_update(_update(Installation("script", running)))

    assert vicoa == [str(tmp_path / f"root/runtime/{NEW}/vicoa")]
    assert running.is_file()


def test_npm_install_that_needs_root_moves_to_the_home_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _script(monkeypatch, INSTALLS)
    monkeypatch.setattr(Installation, "npm_needs_root", property(lambda self: True))
    monkeypatch.setenv("VICOA_INSTALL_DIR", str(tmp_path / "home"))
    modules = tmp_path / "usr/lib/node_modules"
    installation = Installation("npm", modules / "@vicoa/cli/bin/vicoa", modules)

    vicoa = upgrade.install_update(_update(installation))

    assert vicoa == [str(tmp_path / f"home/runtime/{NEW}/vicoa")]


def _npm(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, body: str) -> Installation:
    """An npm install under one prefix, with another Node.js's npm on the PATH."""
    modules = tmp_path / "nvm/v20/lib/node_modules"
    binary = _fake_vicoa(modules / "@vicoa/cli-linux-x64/bin/vicoa", "1.10.0")
    npm = tmp_path / "bin/npm"
    npm.parent.mkdir()
    npm.write_text(f"#!/bin/sh\n{body}\n")
    npm.chmod(0o755)
    monkeypatch.setenv("PATH", f"{npm.parent}:/usr/bin:/bin")
    return Installation("npm", binary, modules)


def test_npm_install_is_upgraded_under_its_own_prefix(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    installation = _npm(
        tmp_path,
        monkeypatch,
        f"""echo "$@" > {tmp_path}/args
printf '#!/bin/sh\\necho "vicoa version {NEW}"\\n' > {tmp_path}/nvm/v20/lib/node_modules/@vicoa/cli-linux-x64/bin/vicoa""",
    )

    vicoa = upgrade.install_update(_update(installation))

    assert vicoa == [str(installation.executable)]
    assert (tmp_path / "args").read_text().split() == [
        "install",
        "-g",
        "@vicoa/cli@latest",
        "--prefix",
        str(tmp_path / "nvm/v20"),
    ]


@pytest.mark.parametrize(
    "npm_does, reason",
    [("exit 1", "stopped with an error"), ("exit 0", "vicoa is still 1.10.0")],
)
def test_an_upgrade_that_did_not_happen_is_reported(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, npm_does: str, reason: str
) -> None:
    installation = _npm(tmp_path, monkeypatch, npm_does)

    with pytest.raises(upgrade.UpgradeFailed, match=reason):
        upgrade.install_update(_update(installation))


def test_a_new_version_that_does_not_start_is_reported(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _script(
        monkeypatch,
        INSTALLS.replace('echo "vicoa version %s"', "echo GLIBC_2.35 >&2; exit 1 # %s"),
    )
    running = _fake_vicoa(tmp_path / "root/runtime/1.10.0/vicoa", "1.10.0")

    with pytest.raises(upgrade.UpgradeFailed, match="does not start: GLIBC_2.35"):
        upgrade.install_update(_update(Installation("script", running)))


def test_programs_we_start_do_not_get_the_bundles_libraries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setenv("LD_LIBRARY_PATH", "/bundle/_internal")
    monkeypatch.setenv("_PYI_ARCHIVE_FILE", "/bundle/vicoa")
    assert "LD_LIBRARY_PATH" not in upgrade._child_env()
    assert "_PYI_ARCHIVE_FILE" not in upgrade._child_env()

    monkeypatch.setenv("LD_LIBRARY_PATH_ORIG", "/users/own")
    assert upgrade._child_env()["LD_LIBRARY_PATH"] == "/users/own"


@pytest.fixture
def daemons(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    """One daemon at https://a, whose command line and terminal a test can set."""
    state = SimpleNamespace(
        command="/x/vicoa daemon --api-key k --base-url https://a",
        in_terminal=False,
        calls=[],
    )
    monkeypatch.setattr(upgrade, "list_running_daemons", lambda: [("https://a", 42)])
    monkeypatch.setattr(upgrade, "_read_process_command", lambda pid: state.command)
    monkeypatch.setattr(upgrade, "_runs_in_a_terminal", lambda pid: state.in_terminal)
    monkeypatch.setattr(upgrade.credentials_state, "load_api_key", lambda url: "stored")
    monkeypatch.setattr(
        upgrade,
        "stop_background_daemon",
        lambda base_url: state.calls.append("stop") or (True, ""),
    )
    monkeypatch.setattr(
        upgrade,
        "ensure_background_daemon_running",
        lambda **kwargs: state.calls.append(kwargs),
    )
    return state


def test_background_daemon_moves_to_the_new_version(daemons: SimpleNamespace) -> None:
    upgrade._restart_daemons(["/new/vicoa"], assume_yes=True)

    assert daemons.calls == [
        "stop",
        {"api_key": "stored", "base_url": "https://a", "vicoa": ["/new/vicoa"]},
    ]


def test_daemon_in_someones_terminal_is_only_named(
    daemons: SimpleNamespace, capsys: pytest.CaptureFixture[str]
) -> None:
    daemons.in_terminal = True

    upgrade._restart_daemons(["/new/vicoa"], assume_yes=True)

    assert daemons.calls == []
    assert "pid 42" in capsys.readouterr().out


def test_desktop_apps_daemon_is_left_alone(
    daemons: SimpleNamespace, capsys: pytest.CaptureFixture[str]
) -> None:
    daemons.command = "/app/vicoa daemon --local-listener --base-url https://a"

    upgrade._restart_daemons(["/new/vicoa"], assume_yes=True)

    assert daemons.calls == []
    assert capsys.readouterr().out == ""


def test_daemon_is_not_restarted_without_an_answer(
    daemons: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(upgrade.menu, "can_ask", lambda: False)

    upgrade._restart_daemons(["/new/vicoa"], assume_yes=False)

    assert daemons.calls == []


def test_a_daemon_can_be_started_on_another_version() -> None:
    command = machine_daemon.build_daemon_command(
        api_key="k", base_url="https://a", vicoa=["/new/vicoa"]
    )
    assert command == [
        "/new/vicoa",
        *("daemon", "--api-key", "k", "--base-url", "https://a"),
    ]


@pytest.fixture
def offer(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    """An update on offer to a person at a terminal, who gives ``state.answer``."""
    state = SimpleNamespace(answer=None, asked=0, events=[], method="script")
    monkeypatch.delenv("VICOA_AGENT_INSTANCE_ID", raising=False)
    monkeypatch.setattr(
        upgrade,
        "available_update",
        lambda current: _update(Installation(state.method, Path("/x/vicoa"))),
    )
    monkeypatch.setattr(upgrade.menu, "can_ask", lambda: True)

    def choose(options: list[str], *, hint: str, timeout: float) -> int | None:
        state.asked += 1
        assert timeout == upgrade.PROMPT_SECONDS
        return state.answer

    monkeypatch.setattr(upgrade.menu, "choose", choose)
    record = state.events.append
    monkeypatch.setattr(upgrade, "print_notice", lambda update: record("notice"))
    monkeypatch.setattr(upgrade, "skip_version", lambda v: record(f"skip {v}"))
    monkeypatch.setattr(
        upgrade, "install_update", lambda update: record("install") or ["/new"]
    )
    monkeypatch.setattr(
        upgrade, "_restart_daemons", lambda vicoa, assume_yes: record("restart")
    )
    monkeypatch.setattr(upgrade, "_continue_as", lambda vicoa: record("continue"))
    return state


@pytest.mark.parametrize(
    "answer, starts_daemon, events",
    [
        (0, True, ["install", "continue"]),
        (0, False, ["install", "restart", "continue"]),
        (1, True, []),
        (2, True, [f"skip {NEW}"]),
        (None, True, []),
    ],
)
def test_answers(
    offer: SimpleNamespace, answer: int | None, starts_daemon: bool, events: list[str]
) -> None:
    offer.answer = answer

    upgrade.offer_update("1.10.0", starts_daemon=starts_daemon)

    assert offer.events == events


@pytest.mark.parametrize("why", ["nobody there", "an agent's session", "npx"])
def test_only_a_notice_when_it_should_not_ask(
    offer: SimpleNamespace, monkeypatch: pytest.MonkeyPatch, why: str
) -> None:
    if why == "nobody there":
        monkeypatch.setattr(upgrade.menu, "can_ask", lambda: False)
    elif why == "an agent's session":
        monkeypatch.setenv("VICOA_AGENT_INSTANCE_ID", "s")
    else:
        offer.method = "npx"

    upgrade.offer_update("1.10.0", starts_daemon=True)

    assert offer.asked == 0
    assert offer.events == ["notice"]


def test_a_failed_upgrade_starts_the_version_that_is_there(
    offer: SimpleNamespace,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def fail(update: Update) -> list[str]:
        raise upgrade.UpgradeFailed("no network")

    monkeypatch.setattr(upgrade, "install_update", fail)
    offer.answer = 0

    upgrade.offer_update("1.10.0", starts_daemon=True)

    assert offer.events == []
    assert "no network. Starting 1.10.0" in capsys.readouterr().err


def _command(
    monkeypatch: pytest.MonkeyPatch,
    method: InstallMethod,
    *,
    current: str = "1.10.0",
    yes: bool = False,
) -> tuple[int, list[str]]:
    ran: list[str] = []
    monkeypatch.setattr(
        upgrade,
        "current_installation",
        lambda: Installation(method, Path("/x/vicoa"), Path("/usr/lib/node_modules")),
    )
    monkeypatch.setattr(upgrade, "fetch_latest_version", lambda i, timeout: NEW)
    monkeypatch.setattr(
        upgrade, "install_update", lambda update: ran.append("install") or ["/new"]
    )
    monkeypatch.setattr(
        upgrade, "_restart_daemons", lambda vicoa, assume_yes: ran.append("restart")
    )
    monkeypatch.setattr(upgrade.menu, "can_ask", lambda: False)
    return upgrade.run_upgrade_command(Namespace(yes=yes), current), ran


@pytest.mark.parametrize(
    "method, current, code, ran, says",
    [
        ("script", "1.10.0", 0, ["install", "restart"], "1.10.0 → 1.10.16"),
        ("script", NEW, 0, [], "is the latest version"),
        ("desktop", "1.10.0", 0, [], "updates with it"),
        ("source", "1.10.0", 1, [], "Update it with git"),
        ("npx", "1.10.0", 1, [], "npx @vicoa/cli@latest"),
    ],
)
def test_upgrade_command(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    method: InstallMethod,
    current: str,
    code: int,
    ran: list[str],
    says: str,
) -> None:
    assert _command(monkeypatch, method, current=current) == (code, ran)
    assert says in capsys.readouterr().out


def test_leaving_an_npm_folder_that_needs_sudo_takes_a_yes(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(Installation, "npm_needs_root", property(lambda self: True))

    assert _command(monkeypatch, "npm") == (1, [])
    assert "sudo npm install -g @vicoa/cli@latest" in capsys.readouterr().out
    assert _command(monkeypatch, "npm", yes=True) == (0, ["install", "restart"])


def test_the_typed_command_carries_on_in_the_new_version(tmp_path: Path) -> None:
    new = tmp_path / "vicoa"
    new.write_text('#!/bin/sh\necho "new got: $*"\n')
    new.chmod(0o755)
    program = (
        "import sys; from vicoa.commands.upgrade import _continue_as; "
        f"sys.argv = ['vicoa', 'daemon', '--poll-interval', '5']; _continue_as([{str(new)!r}])"
    )

    result = subprocess.run(
        [sys.executable, "-c", program], capture_output=True, text=True
    )

    assert result.stdout == "new got: daemon --poll-interval 5\n"
