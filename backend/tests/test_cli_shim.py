"""Sessions get their daemon's own ``vicoa`` first on PATH."""

import os
import shutil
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
    monkeypatch.setattr(cli_shim, "SHELL_ROOT", tmp_path / "shell")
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


@pytest.fixture
def home_with_another_vicoa(tmp_path: Path) -> Path:
    home = tmp_path / "home"
    other = home / "other"
    other.mkdir(parents=True)
    (other / "vicoa").write_text("#!/bin/sh\necho other\n")
    (other / "vicoa").chmod(0o755)
    for name in (".zprofile", ".bash_profile"):
        (home / name).write_text(f'export PATH="{other}:$PATH" LOADED=yes\n')
    return home


SAY = 'vicoa; echo "$LOADED ${ZDOTDIR-unset} ${BASH_ENV-unset}"; env vicoa'


def _run(shell: str, home: Path, flags: str = "-lc", **extra: str) -> list[str]:
    if shutil.which(shell) is None:
        pytest.skip(f"no {shell}")
    env = {"HOME": str(home), "PATH": "/usr/bin:/bin", **extra}
    env.update(cli_shim.codex_shell_env(env))
    done = subprocess.run(
        [shell, flags, SAY], env=env, capture_output=True, text=True, check=False
    )
    return done.stdout.splitlines()


@posix_only
@pytest.mark.parametrize("shell", ["zsh", "bash"])
def test_a_login_shell_runs_our_command_and_keeps_the_users_setup(
    python_install: Path, home_with_another_vicoa: Path, shell: str
) -> None:
    ours, environment, on_path = _run(shell, home_with_another_vicoa)

    assert ours == "own"
    assert environment.split()[0] == "yes"
    assert on_path == "other"


@posix_only
@pytest.mark.parametrize(("shell", "position"), [("zsh", 1), ("bash", 2)])
def test_a_command_does_not_see_how_it_got_there(
    python_install: Path, home_with_another_vicoa: Path, shell: str, position: int
) -> None:
    environment = _run(shell, home_with_another_vicoa)[1]

    assert environment.split()[position] == "unset"


@posix_only
def test_a_users_own_zdotdir_is_used_and_handed_back(
    python_install: Path, home_with_another_vicoa: Path, tmp_path: Path
) -> None:
    dotfiles = tmp_path / "dot files"
    dotfiles.mkdir()
    (dotfiles / ".zshenv").write_text("export LOADED=theirs\n")

    ours, environment = _run(
        "zsh", home_with_another_vicoa, "-c", ZDOTDIR=str(dotfiles)
    )[:2]

    assert ours == "own"
    assert environment.startswith(f"theirs {dotfiles}")


@posix_only
@pytest.mark.parametrize("shell", ["zsh", "bash"])
def test_the_shell_codex_wraps_around_a_command_passes_it_on(
    python_install: Path, home_with_another_vicoa: Path, tmp_path: Path, shell: str
) -> None:
    if shutil.which(shell) is None:
        pytest.skip(f"no {shell}")
    snapshot = tmp_path / "shell_snapshots" / "one.sh"
    snapshot.parent.mkdir()
    snapshot.write_text(f'export PATH="{home_with_another_vicoa / "other"}:$PATH"\n')
    # Codex sets its own overrides again after the snapshot, from the values
    # this shell started with.
    wrapped = f"""
      zdotdir="${{ZDOTDIR-}}" bash_env="${{BASH_ENV-}}"
      . '{snapshot}'
      export ZDOTDIR="$zdotdir" BASH_ENV="$bash_env"
      exec {shell} -c 'vicoa; env vicoa'
    """
    env = {"HOME": str(home_with_another_vicoa), "PATH": "/usr/bin:/bin"}
    env.update(cli_shim.codex_shell_env(env))

    done = subprocess.run(
        [shell, "-c", wrapped], env=env, capture_output=True, text=True, check=False
    )

    assert done.stdout.split() == ["own", "other"]


@posix_only
def test_a_users_own_bash_env_is_left_alone(python_install: Path) -> None:
    assert "BASH_ENV" not in cli_shim.codex_shell_env({"BASH_ENV": "/etc/theirs"})


def test_no_command_changes_no_login_shell(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(sys, "frozen", False, raising=False)
    monkeypatch.setattr(sys, "executable", str(tmp_path / "python"))

    assert cli_shim.codex_shell_env({}) == {}
