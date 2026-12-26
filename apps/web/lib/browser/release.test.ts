import { expect, test } from 'vitest';
import { nextToRelease, type LivePage } from './release';

const MINUTE = 60_000;
const NOW = 1_000 * MINUTE;
const hidden = (id: string, minutes: number): LivePage => ({ id, hiddenAt: NOW - minutes * MINUTE });
const shown = (id: string): LivePage => ({ id, hiddenAt: null });
const none = new Set<string>();

test('keeps a few recent pages', () => {
  expect(nextToRelease([hidden('a', 29), hidden('b', 1), shown('c'), hidden('d', 5)], NOW, none)).toBeNull();
});

test('lets go of a page hidden for half an hour', () => {
  expect(nextToRelease([hidden('a', 5), hidden('b', 30)], NOW, none)).toBe('b');
});

test('over the limit, lets go of the longest hidden', () => {
  const pages = [hidden('a', 1), hidden('b', 3), hidden('c', 2), shown('d'), shown('e')];
  expect(nextToRelease(pages, NOW, none)).toBe('b');
});

test('passes over a busy page for the next one', () => {
  const pages = [hidden('a', 1), hidden('b', 3), hidden('c', 2), shown('d'), shown('e')];
  expect(nextToRelease(pages, NOW, new Set(['b']))).toBe('c');
});

test('never takes a page on screen', () => {
  expect(nextToRelease(['a', 'b', 'c', 'd', 'e', 'f'].map(shown), NOW, none)).toBeNull();
});
