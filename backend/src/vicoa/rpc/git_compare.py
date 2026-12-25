"""Daemon RPC handlers behind the Changes tab's branch view and repo picker.

A comparison runs from the merge base to the working tree: commits that landed
on the other branch since stay out, as in a pull request, and uncommitted and
untracked files are in, so a session's changes show up before the agent has
committed them.
"""

from __future__ import annotations

import os
from collections import deque
from pathlib import Path
from typing import Any

from vicoa.file_sync import get_excluded_dir_names
from vicoa.rpc.git_ops import (
    _HEX_RE,
    _STATUS_ENTRY_LIMIT,
    _count_untracked_additions,
    _finalize_diff,
    _git,
    _parse_numstat,
    _rev_parse,
    _synthesize_all_additions_diff,
)
from vicoa.rpc.paths import OutsideProject, resolve_inside_project

_SUBMODULE_MODE = "160000"

# Most recently committed first, so a cap drops the branches nobody touches.
_BRANCH_LIMIT = 1000

_DEFAULT_BRANCH_NAMES = ("main", "master")

# `~/work/<client>/<repo>` is the deepest common layout. The directory budget
# bounds a folder that holds far more than repositories.
_REPO_SCAN_DEPTH = 3
_REPO_SCAN_MAX_DIRS = 4000
_REPO_LIMIT = 50


def _toplevel(cwd: str) -> Path | None:
    abs_dir = Path(os.path.expanduser(cwd)).resolve()
    top = _rev_parse(abs_dir, "--show-toplevel")
    return Path(top).resolve() if top else None


def _ref_exists(repo: Path, ref: str) -> bool:
    return _rev_parse(repo, "--verify", "--quiet", f"{ref}^{{commit}}") is not None


def _short_ref(ref: str) -> str:
    for prefix in ("refs/heads/", "refs/remotes/"):
        if ref.startswith(prefix):
            return ref.removeprefix(prefix)
    return ref


def _is_branch_ref(ref: object) -> bool:
    return isinstance(ref, str) and ref.startswith(("refs/heads/", "refs/remotes/"))


def _default_base_ref(repo: Path) -> str | None:
    """The branch a pull request from this checkout would most likely target.

    The remote's own default branch first, because a local `main` is often
    behind it. `origin/HEAD` is only recorded by `git clone`, so a repository
    whose remote was added by hand falls back to the usual names.
    """
    remotes = _git(repo, "remote").stdout.decode("utf-8", errors="replace").split()
    remote = "origin" if "origin" in remotes else (remotes[0] if remotes else None)
    if remote:
        head = _git(repo, "symbolic-ref", "--quiet", f"refs/remotes/{remote}/HEAD")
        ref = head.stdout.decode("utf-8", errors="replace").strip()
        if head.returncode == 0 and _ref_exists(repo, ref):
            return ref
    candidates = [
        *(f"refs/remotes/{remote}/{name}" for name in _DEFAULT_BRANCH_NAMES if remote),
        *(f"refs/heads/{name}" for name in _DEFAULT_BRANCH_NAMES),
    ]
    return next((ref for ref in candidates if _ref_exists(repo, ref)), None)


def git_branches(cwd: str) -> dict[str, Any]:
    """Branches the checkout at `cwd` can be compared with, newest commit first.

    `{branches: [{ref, name, remote}], default_base}`: `ref` is the full ref
    name `git-compare` takes as `base`, `name` the one to show, and
    `default_base` the ref a comparison without a `base` uses (null when the
    repository has no obvious one).
    """
    repo = _toplevel(cwd)
    if repo is None:
        return {"error": "not_a_repo"}
    proc = _git(
        repo,
        "for-each-ref",
        "--sort=-committerdate",
        f"--count={_BRANCH_LIMIT}",
        "--format=%(refname)%00%(symref)",
        "refs/heads",
        "refs/remotes",
    )
    branches: list[dict[str, Any]] = []
    for line in proc.stdout.decode("utf-8", errors="replace").splitlines():
        ref, _, symref = line.partition("\x00")
        # `origin/HEAD` only points at a branch that is listed itself.
        if not ref or symref:
            continue
        branches.append(
            {
                "ref": ref,
                "name": _short_ref(ref),
                "remote": ref.startswith("refs/remotes/"),
            }
        )
    return {"branches": branches, "default_base": _default_base_ref(repo)}


def _parse_raw_diff(blob: bytes) -> dict[str, dict[str, Any]]:
    """Entries of `git diff --raw -z`, by path.

    A record is `:<old mode> <new mode> <old sha> <new sha> <status>`, then the
    path, or the old and the new path for a rename. A conflicted file is listed
    twice, as `U` and with its working-tree change; the later record wins.
    """
    entries: dict[str, dict[str, Any]] = {}
    parts = iter(blob.decode("utf-8", errors="replace").split("\x00"))
    for head in parts:
        if not head.startswith(":"):
            continue
        old_mode, new_mode, _old, _new, status = head[1:].split(" ")
        path = next(parts, "")
        entry: dict[str, Any] = {"status": status[0], "additions": 0, "deletions": 0}
        if status[0] in ("R", "C"):
            entry["old_path"] = path
            path = next(parts, "")
        if _SUBMODULE_MODE in (old_mode, new_mode):
            entry["is_submodule"] = True
        entries[path] = {"path": path, **entry}
    return entries


def _untracked_paths(repo: Path) -> list[str]:
    proc = _git(repo, "ls-files", "--others", "--exclude-standard", "-z")
    paths = proc.stdout.decode("utf-8", errors="replace").split("\x00")
    # A trailing slash is a repository of its own, which this one can't commit.
    return [path for path in paths if path and not path.endswith("/")]


def _ahead_behind(repo: Path, base: str) -> tuple[int, int]:
    proc = _git(repo, "rev-list", "--left-right", "--count", f"{base}...HEAD")
    counts = proc.stdout.split()
    if proc.returncode != 0 or len(counts) != 2:
        return 0, 0
    return int(counts[1]), int(counts[0])


def git_compare(cwd: str, base: str | None = None) -> dict[str, Any]:
    """Everything the checkout at `cwd` changes compared with `base`.

    `base` is a full branch ref from `git-branches`; without one the default
    base is used. Returns `{base, base_name, merge_base, ahead, behind,
    files}`: `ahead`/`behind` count commits, and `files` are shaped like
    `git-status` entries, with paths relative to the repository root and
    untracked files as `??`. Past the entry limit the list is cut and
    `did_hit_limit` is set with the full count in `file_count`.

    Errors: `not_a_repo`, `no_commits`, `no_base` (nothing to default to),
    `unknown_base` (the branch is gone), `no_merge_base` (no shared history,
    or a shallow clone that doesn't reach it).
    """
    repo = _toplevel(cwd)
    if repo is None:
        return {"error": "not_a_repo"}
    if not _ref_exists(repo, "HEAD"):
        return {"error": "no_commits"}
    if base is None:
        base = _default_base_ref(repo)
        if base is None:
            return {"error": "no_base"}
    elif not _is_branch_ref(base) or not _ref_exists(repo, base):
        return {"error": "unknown_base"}

    found = _git(repo, "merge-base", base, "HEAD")
    merge_base = found.stdout.decode().strip()
    if found.returncode != 0 or not merge_base:
        return {"error": "no_merge_base"}

    diff = ["diff", "--no-ext-diff", "-M", "-z"]
    entries = _parse_raw_diff(_git(repo, *diff, "--raw", merge_base).stdout)
    counts = _parse_numstat(_git(repo, *diff, "--numstat", merge_base).stdout)
    for path, entry in entries.items():
        entry["additions"], entry["deletions"] = counts.get(path, (0, 0))

    untracked = [path for path in _untracked_paths(repo) if path not in entries]
    file_count = len(entries) + len(untracked)
    did_hit_limit = file_count > _STATUS_ENTRY_LIMIT
    for path in untracked[: max(0, _STATUS_ENTRY_LIMIT - len(entries))]:
        entries[path] = {
            "path": path,
            "status": "??",
            "additions": 0
            if did_hit_limit
            else _count_untracked_additions(repo / path),
            "deletions": 0,
        }

    ahead, behind = _ahead_behind(repo, base)
    result: dict[str, Any] = {
        "base": base,
        "base_name": _short_ref(base),
        "merge_base": merge_base,
        "ahead": ahead,
        "behind": behind,
        "files": sorted(entries.values(), key=lambda entry: entry["path"])[
            :_STATUS_ENTRY_LIMIT
        ],
    }
    if did_hit_limit:
        result["did_hit_limit"] = True
        result["file_count"] = file_count
    return result


def git_compare_diff(
    cwd: str,
    merge_base: str,
    path: str,
    old_path: str | None = None,
    ignore_whitespace: bool = False,
) -> dict[str, Any]:
    """One file of a `git-compare` result, shaped like `git-diff`.

    `merge_base` is that result's commit, so the diff matches the list it was
    opened from even if the base branch has moved since. `old_path` is the
    entry's, for a renamed file.
    """
    if not isinstance(merge_base, str) or not _HEX_RE.match(merge_base):
        return {"error": "unknown_base"}
    repo = _toplevel(cwd)
    if repo is None:
        return {"error": "not_a_repo"}
    paths = [path] if old_path is None else [old_path, path]
    try:
        for candidate in paths:
            resolve_inside_project(repo, candidate)
    except OutsideProject:
        return {"error": "outside_project"}

    abs_file = repo / path
    proc = _git(
        repo,
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-prefix",
        "-M",
        *(["-w"] if ignore_whitespace else []),
        merge_base,
        "--",
        *(f":(literal){candidate}" for candidate in paths),
    )
    if proc.returncode != 0:
        return {"error": "rpc_failed"}
    if not proc.stdout and abs_file.is_file() and not _is_known(repo, merge_base, path):
        return _synthesize_all_additions_diff(abs_file, path)
    size = abs_file.stat().st_size if abs_file.is_file() else 0
    return _finalize_diff(proc.stdout, path, size)


def _is_known(repo: Path, commit: str, path: str) -> bool:
    """Whether git tracks `path`, or did at `commit`: an empty diff of such a
    file means "unchanged", not "untracked"."""
    listed = _git(repo, "ls-files", "--error-unmatch", "--", f":(literal){path}")
    if listed.returncode == 0:
        return True
    return _git(repo, "cat-file", "-e", f"{commit}:{path}").returncode == 0


def _current_branch(repo: Path) -> str:
    proc = _git(repo, "symbolic-ref", "--quiet", "--short", "HEAD")
    branch = proc.stdout.decode("utf-8", errors="replace").strip()
    return branch or _rev_parse(repo, "--short", "HEAD") or ""


def _nested_repo_dirs(root: Path) -> list[Path]:
    """Breadth first, so the limits drop the deepest repositories."""
    excluded = get_excluded_dir_names()
    found: list[Path] = []
    queue: deque[tuple[Path, int]] = deque([(root, 0)])
    visited = 0
    while queue and visited < _REPO_SCAN_MAX_DIRS and len(found) < _REPO_LIMIT:
        folder, depth = queue.popleft()
        visited += 1
        try:
            with os.scandir(folder) as entries:
                listing = sorted(entries, key=lambda entry: entry.name)
        except OSError:
            continue  # Unreadable, or gone since it was listed.
        if folder != root and any(entry.name == ".git" for entry in listing):
            found.append(folder)
        if depth == _REPO_SCAN_DEPTH:
            continue
        for entry in listing:
            if entry.name.startswith(".") or entry.name in excluded:
                continue
            if entry.is_dir(follow_symlinks=False):
                queue.append((folder / entry.name, depth + 1))
    return found


def git_repos(cwd: str) -> dict[str, Any]:
    """The repositories a session in `cwd` can look at.

    `{repos: [{path, name, branch}]}`: first the one `cwd` belongs to, with an
    empty `path`, then those inside `cwd`, by their path from it. Repositories
    that the outer one ignores or pins as submodules are included; that is
    usually why its own status says nothing about them.
    """
    root = Path(os.path.expanduser(cwd)).resolve()
    if not root.is_dir():
        return {"error": "not_found"}
    repos: list[dict[str, Any]] = []
    top = _toplevel(cwd)
    if top is not None:
        repos.append({"path": "", "name": top.name, "branch": _current_branch(top)})
    # Walking a home folder would reach ~/Documents and friends, which macOS
    # answers with a permission prompt for each.
    if root in (Path.home().resolve(), Path(root.anchor)):
        return {"repos": repos}
    for folder in _nested_repo_dirs(root):
        # Git skips a broken `.git` and answers for the repository around it.
        if _toplevel(str(folder)) != folder:
            continue
        path = folder.relative_to(root).as_posix()
        repos.append(
            {"path": path, "name": folder.name, "branch": _current_branch(folder)}
        )
    return {"repos": repos}
