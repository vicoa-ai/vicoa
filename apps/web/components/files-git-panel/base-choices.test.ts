import { describe, expect, it } from 'vitest';
import { baseChoices, shortRef } from './base-choices';
import { filterGroups } from './search-picker-filter';

const local = (name: string) => ({ ref: `refs/heads/${name}`, name, remote: false });
const remote = (name: string) => ({ ref: `refs/remotes/${name}`, name, remote: true });

describe('baseChoices', () => {
  const listed = {
    default_base: 'refs/remotes/origin/main',
    branches: [local('feature'), remote('origin/feature'), local('main'), remote('origin/main'), local('develop')],
  };

  it('puts the default first and leaves out the branch checked out, not its remote copy', () => {
    const groups = baseChoices(listed, 'feature').map((g) => [g.label, g.items.map((i) => i.label)]);
    expect(groups).toEqual([
      [undefined, ['origin/main']],
      ['Local', ['main', 'develop']],
      ['Remote', ['origin/feature']],
    ]);
  });

  it('lists only what there is', () => {
    expect(baseChoices({ default_base: null, branches: [local('main')] }, 'main')).toEqual([]);
  });

  it('is searched by every word, dropping groups without a match', () => {
    const found = filterGroups(baseChoices(listed, 'feature'), 'ori FEAT');
    expect(found.map((g) => g.items.map((i) => i.label))).toEqual([['origin/feature']]);
    expect(filterGroups(baseChoices(listed, 'feature'), ' ')).toHaveLength(3);
  });
});

describe('shortRef', () => {
  it('drops only the namespace', () => {
    expect(shortRef('refs/remotes/origin/main')).toBe('origin/main');
    expect(shortRef('refs/heads/refs/heads/odd')).toBe('refs/heads/odd');
  });
});
