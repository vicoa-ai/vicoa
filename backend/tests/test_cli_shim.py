"""Sessions get their daemon's own ``vicoa`` first on PATH."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from vicoa import cli_shim

posix_only = pytest.mark.skipif(os.name == "nt", reason="needs symlinks")


@pytest.fixture
def python_install(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    bin_dir = tmp_path / "venv" / "bin"
    bin_dir.mkdir(parents=True)
    (bin_dir / "python").write_text("")
    (bin_dir / "vicoa").write_text("#!/bin/sh\necho own\n")
    (bin_dir / "vicoa").chmod(0o755)
    monkeypatch.setattr(sys, "executable", str(bin_dir / "python"))
    monkeypatch.setattr(sys, "frozen", False, raising=False)
    monkeypatch.setattr(cli_shim, "LINK_ROOT", tmp_path / "links")
    return bin_dir


@posix_only
def test_links_the_command_without_its_neighbours(python_install: Path) -> None:
    directory = cli_shim.own_command_dir()

    assert directory is not None
    assert os.listdir(directory) == ["vicoa"]
    output = subprocess.run(
        ["vicoa"], env={"PATH": directory}, capture_output=True, text=True, check=True
    )
    assert output.stdout == "own\n"


@posix_only
def test_a_dangling_link_is_replaced(python_install: Path) -> None:
    directory = cli_shim.own_command_dir()
    assert directory is not None
    link = Path(directory) / "vicoa"
    link.unlink()
    link.symlink_to("/nowhere/vicoa")

    assert cli_shim.own_command_dir() == directory
    assert link.exists()


@posix_only
def test_goes_first_and_only_once(python_install: Path) -> None:
    directory = cli_shim.own_command_dir()

    path = cli_shim.path_with_own_command(f"/usr/bin:{directory}:/bin")

    assert path == f"{directory}:/usr/bin:/bin"


def test_a_packaged_build_uses_its_own_directory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(tmp_path / "daemon" / "vicoa"))

    assert cli_shim.own_command_dir() == str(tmp_path / "daemon")


def test_no_command_leaves_path_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(sys, "frozen", False, raising=False)
    monkeypatch.setattr(sys, "executable", str(tmp_path / "python"))

    assert cli_shim.path_with_own_command("/usr/bin") == "/usr/bin"
