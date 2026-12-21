import { describe, expect, it } from 'vitest';

import { defaultDirectoryOf, isLaunchFolder, recentDirectoriesOf } from './start-directory';

describe('isLaunchFolder', () => {
  it.each([
    '/',
    'C:\\',
    'C:/',
    'C:\\Windows\\System32',
    'C:\\Program Files\\Vicoa',
    'C:\\Program Files (x86)\\Vicoa',
    'C:\\Users\\ada\\AppData\\Local\\Programs\\Vicoa',
    '~\\AppData\\Local\\Programs\\Vicoa',
  ])('%s is one', (path) => {
    expect(isLaunchFolder(path)).toBe(true);
  });

  it.each([
    '~',
    '~/',
    '/Users/ada',
    '/opt/app',
    '~/code/vicoa',
    'C:\\Users\\ada\\code\\app',
    'C:\\windows-tools',
    'D:\\code\\Program Files parser',
  ])('%s is not', (path) => {
    expect(isLaunchFolder(path)).toBe(false);
  });
});

describe('recentDirectoriesOf', () => {
  it('drops launch folders and keeps the order of the rest', () => {
    expect(
      recentDirectoriesOf({ recent_directories: ['/', '~/code/b', '~/code/a'], home_dir: '/Users/ada' }),
    ).toEqual(['~/code/b', '~/code/a']);
  });

  it('is empty for no machine', () => {
    expect(recentDirectoriesOf(undefined)).toEqual([]);
  });
});

describe('defaultDirectoryOf', () => {
  it('is the most recent real folder', () => {
    expect(
      defaultDirectoryOf({ recent_directories: ['/', '~/code/a'], home_dir: '/Users/ada' }),
    ).toBe('~/code/a');
  });

  it('is home for a new machine that only reported where its app was opened from', () => {
    expect(defaultDirectoryOf({ recent_directories: ['/'], home_dir: '/Users/ada' })).toBe('/Users/ada');
    expect(
      defaultDirectoryOf({
        recent_directories: ['~\\AppData\\Local\\Programs\\Vicoa'],
        home_dir: 'C:\\Users\\ada',
      }),
    ).toBe('C:\\Users\\ada');
  });

  it('is ~/ when the home folder is unknown', () => {
    expect(defaultDirectoryOf({ recent_directories: [], home_dir: null })).toBe('~/');
  });
});
