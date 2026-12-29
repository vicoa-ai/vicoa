"""How the CLI recognises its own install, and the upgrade it suggests for it."""

from __future__ import annotations

import os
import sys
from pathlib import Path, PurePosixPath
from types import SimpleNamespace

import pytest

from vicoa import cli, installation
from vicoa.installation import (
    INSTALL_SH,
    Installation,
    _from_frozen_path,
    _from_python_environment,
    upgrade_command,
)


@pytest.mark.parametrize(
    "path, method",
    [
        ("/home/u/.vicoa/runtime/1.10.16/vicoa", "script"),
        ("/opt/vicoa-root/runtime/1.10.16/vicoa", "script"),
        (
            "/usr/local/lib/node_modules/@vicoa/cli/node_modules/@vicoa/cli-linux-x64/bin/vicoa",
            "npm",
        ),
        (
            "/home/u/.nvm/versions/node/v22.1.0/lib/node_modules/@vicoa/cli-linux-x64/bin/vicoa",
            "npm",
        ),
        (
            "/home/u/.local/share/pnpm/global/5/.pnpm/@vicoa+cli@1.10.16-linux-x64/node_modules/@vicoa/cli/bin/vicoa",
            "pnpm",
        ),
        (
            "/home/u/.bun/install/global/node_modules/@vicoa/cli-linux-x64/bin/vicoa",
            "bun",
        ),
        (
            "/home/u/.npm/_npx/0a1b/node_modules/@vicoa/cli-linux-x64/bin/vicoa",
            "npx",
        ),
        ("/Applications/Vicoa.app/Contents/Resources/daemon/vicoa", "desktop"),
        ("/tmp/.mount_VicoaAb12/resources/daemon/vicoa", "desktop"),
        (
            "/Users/u/Library/Application Support/Vicoa/daemon/1.10.16/vicoa",
            "desktop",
        ),
        ("/usr/bin/vicoa", "unknown"),
    ],
)
def test_frozen_install_is_recognised_by_its_path(path: str, method: str) -> None:
    assert _from_frozen_path(Path(path)).method == method


@pytest.mark.skipif(os.name == "nt", reason="symlinks need a privilege on Windows")
def test_desktop_cli_registered_in_the_script_folder_is_still_the_desktops(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app_daemon = tmp_path / "Vicoa.app/Contents/Resources/daemon"
    app_daemon.mkdir(parents=True)
    (app_daemon / "vicoa").touch()
    runtime = tmp_path / ".vicoa/runtime"
    runtime.mkdir(parents=True)
    (runtime / "1.10.16").symlink_to(app_daemon)

    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(runtime / "1.10.16/vicoa"))

    assert installation.current_installation().method == "desktop"


@pytest.mark.parametrize(
    "marker, method",
    [("uv-receipt.toml", "uv"), ("pipx_metadata.json", "pipx"), (None, "pip")],
)
def test_python_install_is_recognised_by_its_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, marker: str | None, method: str
) -> None:
    monkeypatch.setattr(
        installation,
        "distribution",
        lambda name: SimpleNamespace(read_text=lambda file: None),
    )
    if marker is not None:
        (tmp_path / marker).touch()

    found = _from_python_environment(tmp_path / "bin/python", tmp_path)

    assert found.method == method


def test_package_built_from_a_checkout_is_not_offered_an_upgrade(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        installation,
        "distribution",
        lambda name: SimpleNamespace(read_text=lambda file: '{"dir_info": {}}'),
    )

    found = _from_python_environment(tmp_path / "bin/python", tmp_path)

    assert found.method == "source"
    assert upgrade_command(found) is None


def _npm_install(tmp_path: Path) -> Installation:
    binary = tmp_path / "lib/node_modules/@vicoa/cli-linux-x64/bin/vicoa"
    binary.parent.mkdir(parents=True)
    binary.touch()
    return _from_frozen_path(binary)


@pytest.mark.skipif(os.name == "nt", reason="POSIX permissions")
def test_npm_install_owned_by_root_is_sent_to_the_script(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    found = _npm_install(tmp_path)
    assert upgrade_command(found) == "npm install -g @vicoa/cli@latest"

    # Not chmod: the suite may run as root, which can write anywhere.
    monkeypatch.setattr(installation.os, "access", lambda path, mode: False)
    assert upgrade_command(found) == INSTALL_SH


def _registry(
    monkeypatch: pytest.MonkeyPatch, versions: dict[str, object]
) -> list[str]:
    asked: list[str] = []

    def get(url: str, timeout: int) -> SimpleNamespace:
        asked.append(url)
        host = url.split("/")[2]
        return SimpleNamespace(json=lambda: versions[host])

    monkeypatch.setattr(cli.requests, "get", get)
    monkeypatch.setattr(cli, "get_current_version", lambda: "1.10.0")
    return asked


@pytest.mark.parametrize(
    "method, latest, command",
    [
        ("script", "1.10.16", "vicoa.ai/install."),
        ("pnpm", "1.10.16", "pnpm add -g @vicoa/cli@latest"),
        ("uv", "1.10.13", "uv tool upgrade vicoa"),
    ],
)
def test_banner_names_the_command_for_this_install(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    method: installation.InstallMethod,
    latest: str,
    command: str,
) -> None:
    _registry(
        monkeypatch,
        {
            "registry.npmjs.org": {"version": "1.10.16"},
            "pypi.org": {"info": {"version": "1.10.13"}},
        },
    )
    monkeypatch.setattr(
        cli,
        "current_installation",
        lambda: Installation(method, Path(PurePosixPath("/x/vicoa"))),
    )

    cli.check_for_updates()

    captured = capsys.readouterr()
    assert captured.out == ""
    assert f"1.10.0 → {latest}" in captured.err
    assert command in captured.err


@pytest.mark.parametrize("method", ["desktop", "source"])
def test_no_banner_and_no_request_when_the_cli_is_not_upgraded_by_hand(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    method: installation.InstallMethod,
) -> None:
    asked = _registry(monkeypatch, {})
    monkeypatch.setattr(
        cli, "current_installation", lambda: Installation(method, Path("/x/vicoa"))
    )

    cli.check_for_updates()

    assert asked == []
    assert capsys.readouterr().err == ""
