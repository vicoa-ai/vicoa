import { describe, expect, it } from 'vitest';

import { canonicalGitRemote, gitCloneCommand, gitRemoteLabel, sameGitRemote } from './git-remote';

// The same table is in backend/tests/test_git_remotes.py; keep them in step.
const CASES: [string | null, string | null][] = [
  // The spellings of one GitHub repo.
  ['git@github.com:vicoa-ai/vicoa.git', 'github.com/vicoa-ai/vicoa'],
  ['git@github.com:vicoa-ai/vicoa', 'github.com/vicoa-ai/vicoa'],
  ['https://github.com/vicoa-ai/vicoa', 'github.com/vicoa-ai/vicoa'],
  ['https://github.com/vicoa-ai/vicoa.git', 'github.com/vicoa-ai/vicoa'],
  ['https://github.com/vicoa-ai/vicoa/', 'github.com/vicoa-ai/vicoa'],
  ['https://user:token@github.com/vicoa-ai/vicoa.git', 'github.com/vicoa-ai/vicoa'],
  ['ssh://git@github.com/vicoa-ai/vicoa.git', 'github.com/vicoa-ai/vicoa'],
  ['ssh://git@github.com:22/vicoa-ai/vicoa.git', 'github.com/vicoa-ai/vicoa'],
  ['git+ssh://git@github.com/vicoa-ai/vicoa', 'github.com/vicoa-ai/vicoa'],
  ['git://github.com/vicoa-ai/vicoa.git', 'github.com/vicoa-ai/vicoa'],
  ['  git@GitHub.com:Vicoa-AI/Vicoa.GIT  ', 'github.com/vicoa-ai/vicoa'],
  // Other hosts: host lowercased, path case kept, nested groups kept.
  ['https://GitLab.com/Group/Sub/Repo.git', 'gitlab.com/group/sub/repo'],
  ['git@git.example.com:Team/Repo.git', 'git.example.com/Team/Repo'],
  ['https://git.example.com:8443/team/repo', 'git.example.com/team/repo'],
  ['ssh://git@[::1]:2222/team/repo.git', '[::1]/team/repo'],
  // An SSH host alias stays its own host.
  ['github-work:vicoa-ai/vicoa.git', 'github-work/vicoa-ai/vicoa'],
  // Local remotes and junk have no canonical form.
  ['/srv/git/repo.git', null],
  ['../repo', null],
  ['./repo.git', null],
  ['file:///srv/git/repo.git', null],
  ['C:\\repos\\app', null],
  ['C:/repos/app', null],
  ['https://github.com', null],
  ['https://github.com/', null],
  ['git@github.com:', null],
  ['', null],
  ['   ', null],
  [null, null],
];

describe('canonicalGitRemote', () => {
  it.each(CASES)('%s → %s', (url, expected) => {
    expect(canonicalGitRemote(url)).toBe(expected);
  });
});

describe('sameGitRemote', () => {
  it('matches two spellings of one repo', () => {
    expect(sameGitRemote('git@github.com:org/repo.git', 'https://github.com/org/repo')).toBe(true);
  });

  it('uses a precomputed key for the first remote', () => {
    expect(sameGitRemote('anything', 'https://github.com/org/repo', 'github.com/org/repo')).toBe(true);
  });

  it('tells two repos apart', () => {
    expect(sameGitRemote('git@github.com:org/repo.git', 'git@github.com:org/other.git')).toBe(false);
  });

  it('compares local remotes exactly', () => {
    expect(sameGitRemote('/srv/git/repo.git', '/srv/git/repo.git')).toBe(true);
    expect(sameGitRemote('/srv/git/repo.git', '/srv/git/other.git')).toBe(false);
    expect(sameGitRemote('/srv/git/repo.git', 'git@github.com:org/repo.git')).toBe(false);
  });

  it('is false when either is missing', () => {
    expect(sameGitRemote(null, 'git@github.com:org/repo.git')).toBe(false);
    expect(sameGitRemote('git@github.com:org/repo.git', '')).toBe(false);
  });
});

describe('gitRemoteLabel', () => {
  it('names a network remote by its owner/repo', () => {
    expect(gitRemoteLabel('git@github.com:Vicoa-AI/Vicoa.git')).toBe('vicoa-ai/vicoa');
    expect(gitRemoteLabel('anything', 'gitlab.com/group/sub/repo')).toBe('group/sub/repo');
  });

  it('keeps a local remote as it is', () => {
    expect(gitRemoteLabel('/srv/git/repo.git')).toBe('/srv/git/repo.git');
  });
});

describe('gitCloneCommand', () => {
  it('leaves a ~/ path for the shell to expand', () => {
    expect(gitCloneCommand('git@github.com:org/repo.git', '~/code/repo')).toBe(
      'git clone git@github.com:org/repo.git ~/code/repo',
    );
  });

  it('quotes what a shell would split or expand', () => {
    expect(gitCloneCommand('https://github.com/org/repo', "~/my code/it's")).toBe(
      "git clone https://github.com/org/repo ~/'my code/it'\\''s'",
    );
    expect(gitCloneCommand('https://github.com/org/repo', '/srv/$HOME')).toBe(
      "git clone https://github.com/org/repo '/srv/$HOME'",
    );
  });
});
