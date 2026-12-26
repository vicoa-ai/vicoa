"""Canonical identity of a git remote URL.

One repository is cloned under many spellings: ``git@github.com:org/repo.git``
on one machine, ``https://github.com/org/repo`` on another,
``ssh://git@github.com:22/org/repo`` on a third. Project matching compares
remotes to file a session into the project its repo already has, so it
compares this canonical form, ``host/owner/repo``, never the raw URL. The raw
URL is still what a project stores and shows (it can be cloned from, and
``project_icons`` parses it).

Rules:

* the host is lowercased; credentials, the port, a trailing ``.git`` and
  surrounding slashes are dropped;
* on hosts whose paths are case-insensitive (``github.com``, ``gitlab.com``,
  ``bitbucket.org``) the path is lowercased too, so ``Org/Repo`` and
  ``org/repo`` are one repo;
* scp-style ``user@host:path``, ``ssh://``, ``git+ssh://``, ``git://``,
  ``http://`` and ``https://`` are understood;
* a local path or ``file://`` URL has no canonical form (None): the same path
  on two machines is not the same repository. Callers fall back to comparing
  such a remote exactly.

An SSH host alias (``github-work:org/repo``, resolved through ``~/.ssh/config``
on the machine that cloned it) can't be expanded here, so it stays its own
host and only matches the same alias.

The web client has a twin of this function (``apps/web/lib/git-remote.ts``);
the two share a table of cases in their tests and must agree.
"""

from __future__ import annotations

import re

# Hosts whose owner/repo paths are case-insensitive.
_CASE_INSENSITIVE_HOSTS = frozenset({"github.com", "gitlab.com", "bitbucket.org"})

_NETWORK_SCHEMES = frozenset({"ssh", "git+ssh", "ssh+git", "git", "http", "https"})

# scheme://[user[:password]@]host[:port][/path]
_URL = re.compile(
    r"^(?P<scheme>[A-Za-z][A-Za-z0-9+.-]*)://"
    r"(?:[^@/]*@)?"
    r"(?P<host>\[[^\]]+\]|[^:/]+)"
    r"(?::\d*)?"
    r"(?P<path>/.*)?$"
)
# [user@]host:path — git's scp-like syntax. No slash may come before the
# colon (that would be a local path), and the path may not start with "//".
_SCP = re.compile(r"^(?:[^@/:]+@)?(?P<host>[^@/:]+):(?P<path>(?!//).*)$")


def canonical_git_remote(url: str | None) -> str | None:
    """``host/owner/repo`` for a network remote, or None (see the module doc)."""
    if not url:
        return None
    raw = url.strip()
    if not raw:
        return None
    match = _URL.match(raw)
    if match is not None:
        if match.group("scheme").lower() not in _NETWORK_SCHEMES:
            return None
        host, path = match.group("host"), match.group("path") or ""
    else:
        match = _SCP.match(raw)
        if match is None:
            return None
        host, path = match.group("host"), match.group("path")
        # `C:\repo` / `C:/repo`: a Windows drive, not a one-letter host.
        if len(host) == 1:
            return None
    host = host.lower()
    path = path.replace("\\", "/").strip("/")
    if path.lower().endswith(".git"):
        path = path[: -len(".git")].rstrip("/")
    if not host or not path:
        return None
    if host in _CASE_INSENSITIVE_HOSTS:
        path = path.lower()
    return f"{host}/{path}"
