import { describe, expect, it } from 'vitest';
import { DEFAULT_GIT_VIEW, gitViewStorageKey, loadGitView, saveGitView, withBase } from './git-view';

function storageWith(entries: Record<string, string> = {}) {
  const data = new Map(Object.entries(entries));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

describe('the Changes tab of a workspace', () => {
  it('comes back as it was left, per workspace', () => {
    const storage = storageWith();
    const view = withBase({ ...DEFAULT_GIT_VIEW, repo: 'web', view: 'branch' }, 'web', 'refs/heads/develop');
    saveGitView(storage, 'm1:/code/app', view);
    expect(loadGitView(storage, 'm1:/code/app')).toEqual(view);
    expect(loadGitView(storage, 'm1:/code/other')).toEqual(DEFAULT_GIT_VIEW);
  });

  it('opens on its default when what is stored can not be read', () => {
    const key = gitViewStorageKey('w');
    expect(loadGitView(storageWith({ [key]: 'not json' }), 'w')).toEqual(DEFAULT_GIT_VIEW);
    expect(loadGitView(storageWith({ [key]: '{"view":"graph"}' }), 'w')).toEqual(DEFAULT_GIT_VIEW);
  });

  it('goes back to the default branch when the pick is cleared', () => {
    const picked = withBase(withBase(DEFAULT_GIT_VIEW, '', 'refs/heads/a'), 'web', 'refs/heads/b');
    expect(withBase(picked, '', null).bases).toEqual({ web: 'refs/heads/b' });
  });
});
