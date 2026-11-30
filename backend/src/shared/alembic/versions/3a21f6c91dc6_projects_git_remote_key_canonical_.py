"""projects.git_remote_key: canonical remote for matching

Session ↔ project matching compared raw remote URLs, so the same repo cloned
over ssh on one machine and https on another made two projects. The new
column holds the remote's canonical form (``host/owner/repo``); the matcher
compares it, while ``git_remote_url`` keeps the URL as reported (clonable,
shown in Settings, parsed for the owner avatar).

The backfill uses a frozen copy of ``shared.git_remotes.canonical_git_remote``
as of this revision, so a later change to that module can't change what this
migration did. Projects that now share a key are left alone: the matcher picks
the oldest, as it always has for an exact match.

Revision ID: 3a21f6c91dc6
Revises: 6a0b261d035c
Create Date: 2026-11-30 22:59:14.751237

"""

import re
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "3a21f6c91dc6"
down_revision: Union[str, None] = "6a0b261d035c"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_CASE_INSENSITIVE_HOSTS = frozenset({"github.com", "gitlab.com", "bitbucket.org"})
_NETWORK_SCHEMES = frozenset({"ssh", "git+ssh", "ssh+git", "git", "http", "https"})
_URL = re.compile(
    r"^(?P<scheme>[A-Za-z][A-Za-z0-9+.-]*)://"
    r"(?:[^@/]*@)?"
    r"(?P<host>\[[^\]]+\]|[^:/]+)"
    r"(?::\d*)?"
    r"(?P<path>/.*)?$"
)
_SCP = re.compile(r"^(?:[^@/:]+@)?(?P<host>[^@/:]+):(?P<path>(?!//).*)$")


def _canonical_git_remote(url: str | None) -> str | None:
    """Frozen copy of ``shared.git_remotes.canonical_git_remote``."""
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


def upgrade() -> None:
    op.add_column("projects", sa.Column("git_remote_key", sa.Text(), nullable=True))
    op.create_index(
        "ix_projects_user_remote_key",
        "projects",
        ["user_id", "git_remote_key"],
        unique=False,
    )

    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT id, git_remote_url FROM projects WHERE git_remote_url IS NOT NULL"
        )
    ).fetchall()
    updates = [
        {"id": row.id, "key": key}
        for row in rows
        if (key := _canonical_git_remote(row.git_remote_url)) is not None
    ]
    if updates:
        bind.execute(
            sa.text("UPDATE projects SET git_remote_key = :key WHERE id = :id"),
            updates,
        )


def downgrade() -> None:
    op.drop_index("ix_projects_user_remote_key", table_name="projects")
    op.drop_column("projects", "git_remote_key")
