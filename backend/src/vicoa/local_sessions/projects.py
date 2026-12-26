"""This machine's sessions that aren't in Vicoa yet, by the project each would
join.

A row here has to be exactly one project after the import, so sessions are
grouped by the rules the server files them with
(``shared/database/project_matching.py``): a project the user already has
first, which the server is asked about, then the repository (its clones and
worktrees are one project), then the folder, with the plain folders below it.
"""

from __future__ import annotations

import os
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Protocol

from protocol.git_remotes import canonical_git_remote
from vicoa.utils import get_git_identity, get_project_path

from .types import LocalSession, iso

#: Per agent, newest first.
SCAN_LIMIT = 1000
#: Sessions a project's row names per agent, so that one agent's latest are there
#: whichever agents the user picks.
DEFAULT_SESSIONS_PER_PROJECT = 20
_LOOKUP_CHUNK = 500
_FOLDER_CHUNK = 500
_GIT_WORKERS = 8


class ProjectClient(Protocol):
    """The two server calls this needs (``vicoa.sdk.client.VicoaClient``)."""

    def lookup_native_sessions(
        self, *, machine_id: str, agent: str, native_session_ids: list[str]
    ) -> dict[str, str]: ...

    def folder_projects(
        self, *, machine_id: str, home_dir: str, folders: list[dict[str, Any]]
    ) -> list[dict[str, str] | None]: ...


@dataclass(frozen=True)
class _Folder:
    """Absolute paths, unlike the ``~/…`` form the server takes."""

    cwd: str
    repo_root: str | None = None
    remote: str | None = None

    @property
    def root(self) -> str:
        return self.repo_root or self.cwd


@dataclass
class ProjectGroup:
    #: The project they join, when the user already has it.
    project_id: str | None
    name: str
    #: Where the project is on this machine: the main checkout of the clone
    #: used last, or the topmost of its plain folders.
    root: str
    #: Newest first.
    sessions: list[LocalSession] = field(default_factory=list)

    def to_wire(self, limit: int) -> dict[str, Any]:
        directory = get_project_path(self.root)
        by_agent: dict[str, list[LocalSession]] = {}
        named: list[LocalSession] = []
        for session in self.sessions:
            same_agent = by_agent.setdefault(session.agent, [])
            if len(same_agent) < limit:
                named.append(session)
            same_agent.append(session)
        return {
            "id": self.project_id or directory,
            "project_id": self.project_id,
            "name": self.name,
            "project_dir": directory,
            "agents": [
                {
                    "agent": agent,
                    "apps": _distinct(session.app for session in sessions),
                    "updated_at": iso(sessions[0].updated_at),
                    "session_count": len(sessions),
                }
                for agent, sessions in by_agent.items()
            ],
            "sessions": [
                {"agent": session.agent, "native_id": session.native_id}
                for session in named
            ],
        }


def _distinct(values: Iterable[str | None]) -> list[str]:
    return list(dict.fromkeys(value for value in values if value))


def _is_under(path: str, parent: str) -> bool:
    return path == parent or path.startswith(parent.rstrip(os.sep) + os.sep)


def _asks_for_access(path: str) -> bool:
    """Whether reading inside this folder can make macOS ask the user for
    access. ``os.stat`` never does, so these are only looked at that way."""
    if sys.platform != "darwin":
        return False
    home = Path.home()
    return any(
        _is_under(path, str(home / name))
        for name in ("Desktop", "Documents", "Downloads")
    )


def _repo_root_by_stat(cwd: str) -> str | None:
    """The checkout ``cwd`` is in, without opening anything.

    A linked worktree (``.git`` is a file there) gives ``None``: which
    repository it belongs to is written in that file.
    """
    for folder in (Path(cwd), *Path(cwd).parents):
        marker = folder / ".git"
        if marker.is_dir():
            return str(folder)
        if marker.exists():
            return None
    return None


def _identify(cwd: str, recorded_remote: str | None) -> _Folder:
    if _asks_for_access(cwd):
        return _Folder(cwd, _repo_root_by_stat(cwd), recorded_remote)
    repo_root, remote = get_git_identity(cwd)
    return _Folder(
        cwd, os.path.expanduser(repo_root) if repo_root else None, remote or None
    )


def _folders(sessions: list[LocalSession]) -> dict[str, _Folder]:
    remotes: dict[str, str | None] = {}
    for session in sessions:
        cwd = session.cwd
        if cwd and not remotes.get(cwd):
            remotes[cwd] = session.git_remote_url
    present = [cwd for cwd in remotes if os.path.isdir(cwd)]
    if not present:
        return {}
    with ThreadPoolExecutor(max_workers=_GIT_WORKERS) as pool:
        found = pool.map(lambda cwd: _identify(cwd, remotes[cwd]), present)
        return dict(zip(present, found, strict=True))


def _without_linked(
    client: ProjectClient, machine_id: str, sessions: list[LocalSession]
) -> list[LocalSession]:
    linked: set[tuple[str, str]] = set()
    for agent in _distinct(session.agent for session in sessions):
        ids = [session.native_id for session in sessions if session.agent == agent]
        for start in range(0, len(ids), _LOOKUP_CHUNK):
            matches = client.lookup_native_sessions(
                machine_id=machine_id,
                agent=agent,
                native_session_ids=ids[start : start + _LOOKUP_CHUNK],
            )
            linked.update((agent, native_id) for native_id in matches)
    return [s for s in sessions if (s.agent, s.native_id) not in linked]


def _existing_projects(
    client: ProjectClient, machine_id: str, folders: list[_Folder]
) -> dict[str, dict[str, str]]:
    """Keyed by the folder's ``cwd``."""
    found: dict[str, dict[str, str]] = {}
    for start in range(0, len(folders), _FOLDER_CHUNK):
        chunk = folders[start : start + _FOLDER_CHUNK]
        projects = client.folder_projects(
            machine_id=machine_id,
            home_dir=str(Path.home()),
            folders=[
                {
                    "project": get_project_path(folder.cwd),
                    "repo_root": get_project_path(folder.repo_root)
                    if folder.repo_root
                    else None,
                    "git_remote_url": folder.remote,
                }
                for folder in chunk
            ],
        )
        for folder, project in zip(chunk, projects, strict=True):
            if project is not None:
                found[folder.cwd] = project
    return found


def _is_no_project(folder: _Folder) -> bool:
    """The home folder and a filesystem root never become a project. Neither does a
    folder an app keeps for itself (``~/.t3/scratch/…``, ``~/Library/…``) unless it is a
    repository: the user has never seen it."""
    home = Path.home()
    root = Path(folder.root)
    if root == home or root.parent == root:
        return True
    if folder.repo_root or not root.is_relative_to(home):
        return False
    top = root.relative_to(home).parts[0]
    return top.startswith(".") or (sys.platform == "darwin" and top == "Library")


def group_by_project(
    sessions: list[LocalSession],
    folders: dict[str, _Folder],
    existing: dict[str, dict[str, str]],
) -> list[ProjectGroup]:
    """``sessions`` must be newest first; the groups then are too."""
    plain = {
        folder.cwd
        for folder in folders.values()
        if not (folder.repo_root or folder.remote or folder.cwd in existing)
        and not _is_no_project(folder)
    }
    groups: dict[tuple[str, str], ProjectGroup] = {}
    for session in sessions:
        folder = folders.get(session.cwd or "")
        if folder is None:
            continue
        project = existing.get(folder.cwd)
        root = folder.root
        if project is not None:
            key = ("project", project["id"])
        elif _is_no_project(folder):
            continue
        elif folder.remote:
            key = ("remote", canonical_git_remote(folder.remote) or folder.remote)
        else:
            if not folder.repo_root:
                root = min((p for p in plain if _is_under(root, p)), key=len)
            key = ("folder", root)
        group = groups.get(key)
        if group is None:
            groups[key] = group = ProjectGroup(
                project_id=project["id"] if project else None,
                name=project["name"] if project else os.path.basename(root),
                root=root,
            )
        elif _is_under(group.root, root):
            group.root = root
        group.sessions.append(session)
    return list(groups.values())


def pending_projects(
    client: ProjectClient, machine_id: str, sessions: list[LocalSession]
) -> list[ProjectGroup]:
    """The most recently used first.

    Left out: sessions already in Vicoa, those with no project of their own, and those
    whose folder is gone, which couldn't be continued.
    """
    wanted = [session for session in sessions if not session.projectless]
    wanted.sort(key=lambda session: session.updated_at or 0.0, reverse=True)
    wanted = _without_linked(client, machine_id, wanted)
    folders = _folders(wanted)
    existing = _existing_projects(client, machine_id, list(folders.values()))
    return group_by_project(wanted, folders, existing)
