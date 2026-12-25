import { describe, test, expect } from 'vitest';
import { absolutePath, ancestorPaths, flattenTree, joinPath, parentPath, treeKeyAction } from './tree';
import type { FileEntry } from './rpc';

const dir = (name: string): FileEntry => ({ name, type: 'dir' });
const file = (name: string, size = 0): FileEntry => ({ name, type: 'file', size });

describe('ancestorPaths', () => {
  test('returns root-first directory prefixes', () => {
    expect(ancestorPaths('a/b/c')).toEqual(['a', 'a/b', 'a/b/c']);
  });
  test('single segment yields one prefix', () => {
    expect(ancestorPaths('a')).toEqual(['a']);
  });
  test('empty string yields no prefixes', () => {
    expect(ancestorPaths('')).toEqual([]);
  });
  test('ignores empty segments from stray slashes', () => {
    expect(ancestorPaths('a//b/')).toEqual(['a', 'a/b']);
  });
});

describe('joinPath / parentPath', () => {
  test('joins root + child without leading slash', () => {
    expect(joinPath('', 'src')).toBe('src');
    expect(joinPath('src', 'lib')).toBe('src/lib');
  });

  test('parentPath returns the parent or empty string for root children', () => {
    expect(parentPath('src')).toBe('');
    expect(parentPath('src/lib')).toBe('src');
    expect(parentPath('src/lib/foo.ts')).toBe('src/lib');
  });
});

describe('flattenTree', () => {
  test('only the root is flattened when nothing is expanded', () => {
    const listings = new Map<string, FileEntry[]>([
      ['', [dir('src'), file('README.md')]],
    ]);
    const rows = flattenTree(listings, new Set());
    expect(rows).toEqual([
      { path: 'src', name: 'src', type: 'dir', depth: 0, expanded: false, loading: false },
      { path: 'README.md', name: 'README.md', type: 'file', depth: 0, size: 0 },
    ]);
  });

  test('expanded directory expands children inline at correct depth', () => {
    const listings = new Map<string, FileEntry[]>([
      ['', [dir('src')]],
      ['src', [dir('components'), file('index.ts', 100)]],
      ['src/components', [file('button.tsx', 50)]],
    ]);
    const rows = flattenTree(listings, new Set(['src', 'src/components']));
    expect(rows.map((r) => `${r.depth}:${'path' in r ? r.path : ''}`)).toEqual([
      '0:src',
      '1:src/components',
      '2:src/components/button.tsx',
      '1:src/index.ts',
    ]);
  });

  test('expanded directory that has not loaded yet shows as loading', () => {
    const listings = new Map<string, FileEntry[]>([
      ['', [dir('src')]],
    ]);
    const rows = flattenTree(listings, new Set(['src']));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ path: 'src', expanded: true, loading: true });
  });

  test('null listing means in-flight: parent shows expanded + loading', () => {
    const listings = new Map<string, FileEntry[] | null>([
      ['', [dir('src')]],
      ['src', null],
    ]);
    const rows = flattenTree(listings, new Set(['src']));
    expect(rows[0]).toMatchObject({ expanded: true, loading: true });
  });

  test('empty root listing returns no rows', () => {
    const rows = flattenTree(new Map([['', []]]), new Set());
    expect(rows).toEqual([]);
  });
});

describe('treeKeyAction', () => {
  const rows = flattenTree(
    new Map<string, FileEntry[]>([
      ['', [dir('docs'), dir('src'), file('README.md')]],
      ['src', [dir('lib'), file('index.ts')]],
      ['src/lib', []],
    ]),
    new Set(['src', 'src/lib']),
  );
  const act = (path: string, key: string) => treeKeyAction(rows, path, key);

  test('up and down walk the rows on screen, and stop at the ends', () => {
    expect(act('docs', 'ArrowDown')).toEqual({ focus: 'src' });
    expect(act('src/index.ts', 'ArrowDown')).toEqual({ focus: 'README.md' });
    expect(act('src', 'ArrowUp')).toEqual({ focus: 'docs' });
    expect(act('docs', 'ArrowUp')).toBeNull();
    expect(act('README.md', 'ArrowDown')).toBeNull();
  });

  test('right opens a closed folder, then steps into it', () => {
    expect(act('docs', 'ArrowRight')).toEqual({ toggle: 'docs' });
    expect(act('src', 'ArrowRight')).toEqual({ focus: 'src/lib' });
    expect(act('README.md', 'ArrowRight')).toBeNull();
  });

  test('right on an open, empty folder stays put', () => {
    expect(act('src/lib', 'ArrowRight')).toBeNull();
  });

  test('left closes an open folder, else goes to the parent', () => {
    expect(act('src', 'ArrowLeft')).toEqual({ toggle: 'src' });
    expect(act('src/index.ts', 'ArrowLeft')).toEqual({ focus: 'src' });
    expect(act('README.md', 'ArrowLeft')).toBeNull();
  });

  test('home and end go to the first and last row', () => {
    expect(act('src', 'Home')).toEqual({ focus: 'docs' });
    expect(act('src', 'End')).toEqual({ focus: 'README.md' });
  });

  test('a row that is gone, or any other key, does nothing', () => {
    expect(act('gone.ts', 'ArrowDown')).toBeNull();
    expect(act('src', 'Enter')).toBeNull();
  });
});

describe('absolutePath', () => {
  test('joins with the separator the root uses', () => {
    expect(absolutePath('/home/me/app', 'src/index.ts')).toBe('/home/me/app/src/index.ts');
    expect(absolutePath('C:\\me\\app', 'src/index.ts')).toBe('C:\\me\\app\\src\\index.ts');
  });
  test('a root that ends in its separator does not double it', () => {
    expect(absolutePath('/', 'etc/hosts')).toBe('/etc/hosts');
    expect(absolutePath('C:\\', 'a.txt')).toBe('C:\\a.txt');
  });
});
