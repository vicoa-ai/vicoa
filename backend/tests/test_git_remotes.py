"""canonical_git_remote: one repo, many spellings, one key.

The same table is in `apps/web/lib/git-remote.test.ts`; keep them in step.
"""

from __future__ import annotations

import pytest

from protocol.git_remotes import canonical_git_remote

CASES: list[tuple[str | None, str | None]] = [
    # The spellings of one GitHub repo.
    ("git@github.com:vicoa-ai/vicoa.git", "github.com/vicoa-ai/vicoa"),
    ("git@github.com:vicoa-ai/vicoa", "github.com/vicoa-ai/vicoa"),
    ("https://github.com/vicoa-ai/vicoa", "github.com/vicoa-ai/vicoa"),
    ("https://github.com/vicoa-ai/vicoa.git", "github.com/vicoa-ai/vicoa"),
    ("https://github.com/vicoa-ai/vicoa/", "github.com/vicoa-ai/vicoa"),
    ("https://user:token@github.com/vicoa-ai/vicoa.git", "github.com/vicoa-ai/vicoa"),
    ("ssh://git@github.com/vicoa-ai/vicoa.git", "github.com/vicoa-ai/vicoa"),
    ("ssh://git@github.com:22/vicoa-ai/vicoa.git", "github.com/vicoa-ai/vicoa"),
    ("git+ssh://git@github.com/vicoa-ai/vicoa", "github.com/vicoa-ai/vicoa"),
    ("git://github.com/vicoa-ai/vicoa.git", "github.com/vicoa-ai/vicoa"),
    ("  git@GitHub.com:Vicoa-AI/Vicoa.GIT  ", "github.com/vicoa-ai/vicoa"),
    # Other hosts: host lowercased, path case kept, nested groups kept.
    ("https://GitLab.com/Group/Sub/Repo.git", "gitlab.com/group/sub/repo"),
    ("git@git.example.com:Team/Repo.git", "git.example.com/Team/Repo"),
    ("https://git.example.com:8443/team/repo", "git.example.com/team/repo"),
    ("ssh://git@[::1]:2222/team/repo.git", "[::1]/team/repo"),
    # An SSH host alias stays its own host.
    ("github-work:vicoa-ai/vicoa.git", "github-work/vicoa-ai/vicoa"),
    # Local remotes and junk have no canonical form.
    ("/srv/git/repo.git", None),
    ("../repo", None),
    ("./repo.git", None),
    ("file:///srv/git/repo.git", None),
    ("C:\\repos\\app", None),
    ("C:/repos/app", None),
    ("https://github.com", None),
    ("https://github.com/", None),
    ("git@github.com:", None),
    ("", None),
    ("   ", None),
    (None, None),
]


@pytest.mark.parametrize(("url", "expected"), CASES)
def test_canonical_git_remote(url: str | None, expected: str | None) -> None:
    assert canonical_git_remote(url) == expected
