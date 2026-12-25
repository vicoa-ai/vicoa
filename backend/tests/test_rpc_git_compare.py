from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import pytest

from vicoa.rpc import git_compare as gc


def _git(repo: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args], check=True, capture_output=True
    )
    return proc.stdout.decode().strip()


def _init(repo: Path, branch: str = "main") -> Path:
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-q", "-b", branch, str(repo)], check=True)
    _git(repo, "config", "user.email", "test@example.com")
    _git(repo, "config", "user.name", "Test")
    _git(repo, "config", "commit.gpgsign", "false")
    return repo


def _commit(repo: Path, message: str, **files: str) -> str:
    for name, content in files.items():
        (repo / name.replace("__", ".")).write_text(content)
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", message)
    return _git(repo, "rev-parse", "HEAD")


@pytest.fixture
def feature_repo(tmp_path: Path) -> Path:
    repo = _init(tmp_path / "repo")
    _commit(repo, "seed", app__txt="one\ntwo\n", old__txt="a\nb\nc\nd\ne\n")
    _git(repo, "checkout", "-q", "-b", "feature")
    _commit(repo, "work", app__txt="one\nTWO\n")
    _git(repo, "checkout", "-q", "main")
    _commit(repo, "elsewhere", other__txt="not mine\n")
    _git(repo, "checkout", "-q", "feature")
    return repo


def _files(result: dict[str, Any]) -> dict[str, dict[str, Any]]:
    assert "error" not in result, result
    return {entry["path"]: entry for entry in result["files"]}


def _lines(diff: dict[str, Any]) -> list[tuple[str, str]]:
    assert "error" not in diff, diff
    return [
        (line["type"], line["content"])
        for hunk in diff["hunks"]
        for line in hunk["lines"]
    ]


# --- git_compare --------------------------------------------------------------


def test_compare_leaves_out_what_landed_on_the_base_since(feature_repo: Path) -> None:
    result = gc.git_compare(str(feature_repo))
    assert result["base_name"] == "main"
    assert result["merge_base"] == _git(feature_repo, "merge-base", "main", "HEAD")
    assert (result["ahead"], result["behind"]) == (1, 1)
    assert result["files"] == [
        {"path": "app.txt", "status": "M", "additions": 1, "deletions": 1}
    ]


def test_compare_includes_uncommitted_and_untracked_files(feature_repo: Path) -> None:
    (feature_repo / "old.txt").write_text("a\nb\nc\nd\ne\nf\n")
    (feature_repo / "new.txt").write_text("1\n2\n3\n")
    (feature_repo / ".gitignore").write_text("skip.txt\n")
    (feature_repo / "skip.txt").write_text("ignored\n")
    files = _files(gc.git_compare(str(feature_repo)))
    assert set(files) == {"app.txt", "old.txt", "new.txt", ".gitignore"}
    assert files["old.txt"]["additions"] == 1
    assert files["new.txt"] == {
        "path": "new.txt",
        "status": "??",
        "additions": 3,
        "deletions": 0,
    }


def test_compare_lists_a_file_once_when_committed_and_edited_again(
    feature_repo: Path,
) -> None:
    (feature_repo / "app.txt").write_text("one\nTWO\nthree\n")
    files = _files(gc.git_compare(str(feature_repo)))
    assert files["app.txt"]["additions"] == 2


def test_compare_drops_a_change_that_was_undone(feature_repo: Path) -> None:
    (feature_repo / "app.txt").write_text("one\ntwo\n")
    assert _files(gc.git_compare(str(feature_repo))) == {}


def test_compare_reports_renames_and_deletions(feature_repo: Path) -> None:
    _git(feature_repo, "mv", "old.txt", "renamed.txt")
    _git(feature_repo, "rm", "-q", "app.txt")
    files = _files(gc.git_compare(str(feature_repo)))
    assert files["renamed.txt"]["status"] == "R"
    assert files["renamed.txt"]["old_path"] == "old.txt"
    assert files["app.txt"]["status"] == "D"
    assert "old.txt" not in files


def test_compare_with_a_chosen_branch(feature_repo: Path) -> None:
    _git(feature_repo, "checkout", "-q", "-b", "stacked")
    _commit(feature_repo, "on top", top__txt="top\n")
    result = gc.git_compare(str(feature_repo), base="refs/heads/feature")
    assert result["base_name"] == "feature"
    assert set(_files(result)) == {"top.txt"}


def test_compare_paths_are_from_the_repo_root_in_a_subfolder(
    feature_repo: Path,
) -> None:
    sub = feature_repo / "pkg"
    sub.mkdir()
    (sub / "x.txt").write_text("x\n")
    assert set(_files(gc.git_compare(str(sub)))) == {"app.txt", "pkg/x.txt"}


def test_compare_lists_a_conflicted_file_once(feature_repo: Path) -> None:
    _git(feature_repo, "checkout", "-q", "main")
    _commit(feature_repo, "clash", app__txt="one\nzwei\n")
    _git(feature_repo, "checkout", "-q", "feature")
    subprocess.run(
        ["git", "-C", str(feature_repo), "merge", "main"], capture_output=True
    )
    result = gc.git_compare(str(feature_repo))
    assert [entry["path"] for entry in result["files"]].count("app.txt") == 1


def test_compare_skips_a_repo_inside_the_repo(feature_repo: Path) -> None:
    _commit(_init(feature_repo / "inner"), "inner", a__txt="a\n")
    assert set(_files(gc.git_compare(str(feature_repo)))) == {"app.txt"}


def test_compare_flags_a_submodule(feature_repo: Path, tmp_path: Path) -> None:
    lib = _init(tmp_path / "lib")
    _commit(lib, "lib", lib__txt="lib\n")
    _git(
        feature_repo,
        *("-c", "protocol.file.allow=always"),
        *("submodule", "add", "-q", str(lib), "lib"),
    )
    assert _files(gc.git_compare(str(feature_repo)))["lib"]["is_submodule"] is True


def test_compare_caps_the_list_and_reports_the_true_count(
    feature_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(gc, "_STATUS_ENTRY_LIMIT", 2)
    for i in range(4):
        (feature_repo / f"n{i}.txt").write_text("x\n")
    result = gc.git_compare(str(feature_repo))
    assert len(result["files"]) == 2
    assert result["did_hit_limit"] is True
    assert result["file_count"] == 5


def test_compare_prefers_the_remotes_default_branch(
    feature_repo: Path, tmp_path: Path
) -> None:
    clone = tmp_path / "clone"
    _git(feature_repo, "checkout", "-q", "-b", "trunk", "main")
    subprocess.run(["git", "clone", "-q", str(feature_repo), str(clone)], check=True)
    _git(clone, "branch", "main", "origin/main")
    assert gc.git_compare(str(clone))["base"] == "refs/remotes/origin/trunk"


def test_compare_falls_back_to_main_on_the_remote(
    feature_repo: Path, tmp_path: Path
) -> None:
    clone = tmp_path / "clone"
    subprocess.run(["git", "clone", "-q", str(feature_repo), str(clone)], check=True)
    _git(clone, "remote", "set-head", "origin", "--delete")
    assert gc.git_compare(str(clone))["base"] == "refs/remotes/origin/main"


def test_compare_errors(tmp_path: Path, feature_repo: Path) -> None:
    plain = tmp_path / "plain"
    plain.mkdir()
    assert gc.git_compare(str(plain)) == {"error": "not_a_repo"}
    assert gc.git_compare(str(_init(tmp_path / "empty"))) == {"error": "no_commits"}
    odd = _init(tmp_path / "odd", branch="work")
    _commit(odd, "seed", a__txt="a\n")
    assert gc.git_compare(str(odd)) == {"error": "no_base"}
    gone = gc.git_compare(str(feature_repo), base="refs/heads/gone")
    assert gone == {"error": "unknown_base"}
    _git(feature_repo, "checkout", "-q", "--orphan", "island")
    _commit(feature_repo, "island", z__txt="z\n")
    assert gc.git_compare(str(feature_repo)) == {"error": "no_merge_base"}


@pytest.mark.parametrize("base", ["--output=pwned", "HEAD~1", "main", 5])
def test_compare_takes_only_full_branch_refs(feature_repo: Path, base: Any) -> None:
    assert gc.git_compare(str(feature_repo), base=base) == {"error": "unknown_base"}
    assert not (feature_repo / "pwned").exists()


# --- git_compare_diff ---------------------------------------------------------


def _merge_base(repo: Path) -> str:
    return gc.git_compare(str(repo))["merge_base"]


def test_compare_diff_spans_commits_and_uncommitted_edits(feature_repo: Path) -> None:
    (feature_repo / "app.txt").write_text("one\nTWO\nthree\n")
    diff = gc.git_compare_diff(str(feature_repo), _merge_base(feature_repo), "app.txt")
    assert _lines(diff) == [
        ("context", "one"),
        ("remove", "two"),
        ("add", "TWO"),
        ("add", "three"),
    ]


def test_compare_diff_of_an_untracked_file_is_all_additions(feature_repo: Path) -> None:
    (feature_repo / "new.txt").write_text("1\n2\n")
    diff = gc.git_compare_diff(str(feature_repo), _merge_base(feature_repo), "new.txt")
    assert _lines(diff) == [("add", "1"), ("add", "2")]


def test_compare_diff_of_a_rename_shows_only_the_edit(feature_repo: Path) -> None:
    _git(feature_repo, "mv", "old.txt", "renamed.txt")
    (feature_repo / "renamed.txt").write_text("a\nb\nc\nd\nE\n")
    diff = gc.git_compare_diff(
        str(feature_repo), _merge_base(feature_repo), "renamed.txt", old_path="old.txt"
    )
    assert [line for line in _lines(diff) if line[0] != "context"] == [
        ("remove", "e"),
        ("add", "E"),
    ]


def test_compare_diff_of_a_bracketed_path_matches_only_it(feature_repo: Path) -> None:
    (feature_repo / "[id].txt").write_text("bracket\n")
    (feature_repo / "i.txt").write_text("glob\n")
    _git(feature_repo, "add", "-A")
    diff = gc.git_compare_diff(str(feature_repo), _merge_base(feature_repo), "[id].txt")
    assert _lines(diff) == [("add", "bracket")]


def test_compare_diff_ignoring_whitespace(feature_repo: Path) -> None:
    (feature_repo / "old.txt").write_text("  a\nb\nc\nd\ne\n")
    diff = gc.git_compare_diff(
        str(feature_repo), _merge_base(feature_repo), "old.txt", ignore_whitespace=True
    )
    assert diff["hunks"] == []


def test_compare_diff_refuses_other_revisions_and_outside_paths(
    feature_repo: Path,
) -> None:
    repo = str(feature_repo)
    assert gc.git_compare_diff(repo, "--output=x", "app.txt") == {
        "error": "unknown_base"
    }
    assert gc.git_compare_diff(repo, _merge_base(feature_repo), "../x") == {
        "error": "outside_project"
    }


# --- git_branches -------------------------------------------------------------


def test_branches_lists_local_and_remote_without_the_head_alias(
    feature_repo: Path, tmp_path: Path
) -> None:
    clone = tmp_path / "clone"
    subprocess.run(["git", "clone", "-q", str(feature_repo), str(clone)], check=True)
    result = gc.git_branches(str(clone))
    assert result["default_base"] == "refs/remotes/origin/feature"
    assert {(b["ref"], b["name"], b["remote"]) for b in result["branches"]} == {
        ("refs/heads/feature", "feature", False),
        ("refs/remotes/origin/feature", "origin/feature", True),
        ("refs/remotes/origin/main", "origin/main", True),
    }


def test_branches_outside_a_repo(tmp_path: Path) -> None:
    assert gc.git_branches(str(tmp_path)) == {"error": "not_a_repo"}


# --- git_repos ----------------------------------------------------------------


def test_repos_finds_ignored_and_nested_repos(tmp_path: Path) -> None:
    outer = _init(tmp_path / "outer")
    _commit(outer, "seed", __gitignore="web/\n")
    _commit(_init(outer / "web", branch="dev"), "web", a__txt="a\n")
    _commit(_init(outer / "clients" / "acme"), "acme", a__txt="a\n")
    _commit(_init(outer / "node_modules" / "dep"), "dep", a__txt="a\n")
    (outer / "broken" / ".git").mkdir(parents=True)
    assert gc.git_repos(str(outer)) == {
        "repos": [
            {"path": "", "name": "outer", "branch": "main"},
            {"path": "web", "name": "web", "branch": "dev"},
            {"path": "clients/acme", "name": "acme", "branch": "main"},
        ]
    }


def test_repos_in_a_plain_folder_lists_only_what_is_inside(tmp_path: Path) -> None:
    _commit(_init(tmp_path / "work" / "app"), "app", a__txt="a\n")
    repos = gc.git_repos(str(tmp_path / "work"))["repos"]
    assert [repo["path"] for repo in repos] == ["app"]


def test_repos_does_not_walk_the_home_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _commit(_init(tmp_path / "app"), "app", a__txt="a\n")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    assert gc.git_repos(str(tmp_path)) == {"repos": []}


def test_repos_missing_folder(tmp_path: Path) -> None:
    assert gc.git_repos(str(tmp_path / "gone")) == {"error": "not_found"}
