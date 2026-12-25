import { describe, expect, it } from 'vitest';
import { innermostRepoPath, repoPath, shownRepo, workspacePath } from './git-repos';

const repo = (path: string) => ({ path, name: path || 'root', branch: 'main' });

describe('paths of a nested repository', () => {
  it('map between the repository and the workspace', () => {
    expect(workspacePath('', 'src/a.ts')).toBe('src/a.ts');
    expect(workspacePath('packages/web', 'src/a.ts')).toBe('packages/web/src/a.ts');
    expect(repoPath('packages/web', 'packages/web/src/a.ts')).toBe('src/a.ts');
    expect(repoPath('', 'src/a.ts')).toBe('src/a.ts');
  });

  it('belong to the innermost repository', () => {
    const repos = [repo(''), repo('web'), repo('web/vendor/lib'), repo('website')];
    expect(innermostRepoPath(repos, 'README.md')).toBe('');
    expect(innermostRepoPath(repos, 'web/a.ts')).toBe('web');
    expect(innermostRepoPath(repos, 'web/vendor/lib/a.c')).toBe('web/vendor/lib');
    expect(innermostRepoPath(repos, 'website/a.ts')).toBe('website');
    expect(innermostRepoPath(null, 'web/a.ts')).toBe('');
  });
});

describe('shownRepo', () => {
  it('keeps the chosen repository while it is there', () => {
    expect(shownRepo([repo(''), repo('web')], 'web')).toBe('web');
    expect(shownRepo([repo(''), repo('web')], 'gone')).toBe('');
    expect(shownRepo(null, 'web')).toBe('web');
  });

  it('falls back to the first one inside a folder that is no repository', () => {
    expect(shownRepo([repo('api'), repo('web')], null)).toBe('api');
    expect(shownRepo([], null)).toBe('');
    expect(shownRepo(null, null)).toBe('');
  });
});
