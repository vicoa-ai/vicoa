import { expect, test } from 'vitest';
import { parseSavedTabs, serializeSavedTabs, type SavedTab } from './saved-tabs';

const tab = (savedAt: number, over: Partial<SavedTab> = {}): SavedTab => ({ url: 'http://localhost:3000/', title: 'App', savedAt, ...over });

test('reads back what it wrote', () => {
  const tabs = new Map([
    ['a', tab(1)],
    ['b', tab(2, { title: null, localhostIsThisComputer: true })],
    ['c', tab(3, { width: 'phone' })],
  ]);
  expect(parseSavedTabs(serializeSavedTabs(tabs))).toEqual(tabs);
});

test('keeps the most recent ones', () => {
  const tabs = new Map(Array.from({ length: 250 }, (_, i) => [`t${i}`, tab(i)]));
  const kept = parseSavedTabs(serializeSavedTabs(tabs));
  expect(kept.size).toBe(200);
  expect(kept.has('t249')).toBe(true);
  expect(kept.has('t49')).toBe(false);
});

test('a long title does not cost the tab', () => {
  const kept = parseSavedTabs(serializeSavedTabs(new Map([['a', tab(1, { title: 'x'.repeat(900) })]])));
  expect(kept.get('a')?.title).toHaveLength(500);
});

test('drops what is not a web page, and survives junk', () => {
  expect(parseSavedTabs(null).size).toBe(0);
  expect(parseSavedTabs('{nope').size).toBe(0);
  expect(parseSavedTabs('[1]').size).toBe(0);
  const raw = JSON.stringify({ a: tab(1, { url: 'file:///etc/passwd' }), b: tab(1, { url: 'javascript:1' }), c: 3, d: tab(1) });
  expect([...parseSavedTabs(raw).keys()]).toEqual(['d']);
});

test('an unknown width does not cost the tab', () => {
  const kept = parseSavedTabs(JSON.stringify({ a: { ...tab(1), width: 'watch' } }));
  expect(kept.get('a')?.width).toBeUndefined();
  expect(kept.size).toBe(1);
});
