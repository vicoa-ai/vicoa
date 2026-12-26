import { expect, test } from 'vitest';
import { appKeysInPages } from './app-keys';
import { chord, sameChord, type Chord } from './keys';

const has = (keys: Chord[], wanted: Chord) => keys.some((key) => sameChord(key, wanted));

test('the workspace keys work from inside a page', () => {
  const keys = appKeysInPages(true);
  expect(has(keys, chord(true, 'KeyW', 'primary'))).toBe(true);
  expect(has(keys, chord(true, 'KeyJ', 'primary'))).toBe(true);
  expect(has(keys, chord(true, 'Tab', 'ctrl'))).toBe(true);
  expect(has(keys, chord(true, 'Digit1', 'primary'))).toBe(true);
});

test('a page keeps its search key and plain letters', () => {
  const keys = appKeysInPages(true);
  expect(has(keys, chord(true, 'KeyK', 'primary'))).toBe(false);
  expect(has(keys, chord(true, 'KeyR', 'shift'))).toBe(false);
  expect(has(keys, chord(true, 'KeyA', 'shift'))).toBe(false);
});

test('Ctrl stands in for ⌘ on Windows and Linux', () => {
  expect(has(appKeysInPages(false), { code: 'KeyW', meta: false, ctrl: true, alt: false, shift: false })).toBe(true);
});
