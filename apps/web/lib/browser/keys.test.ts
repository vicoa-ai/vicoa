import { describe, expect, test } from 'vitest';
import { chord, chordsTakenFromPage, eventChord, pageCommand, sameChord } from './keys';

describe('pageCommand', () => {
  test('has the browser meaning of a key on a Mac', () => {
    const press = (code: string, ...mods: ('primary' | 'ctrl' | 'alt' | 'shift')[]) => pageCommand(chord(true, code, ...mods), true);
    expect(press('KeyL', 'primary')).toBe('address');
    expect(press('KeyR', 'primary')).toBe('reload');
    expect(press('KeyR', 'primary', 'shift')).toBe('hard-reload');
    expect(press('BracketLeft', 'primary')).toBe('back');
    expect(press('Equal', 'primary', 'shift')).toBe('zoom-in');
    expect(press('KeyI', 'primary', 'alt')).toBe('devtools');
    expect(press('KeyC', 'primary', 'shift')).toBe('pick');
    expect(press('KeyL', 'ctrl')).toBeNull();
    expect(press('KeyK', 'primary')).toBeNull();
    expect(press('F5')).toBeNull();
  });

  test('has it on Windows and Linux too, with the arrows and F-keys', () => {
    const press = (code: string, ...mods: ('primary' | 'ctrl' | 'alt' | 'shift')[]) => pageCommand(chord(false, code, ...mods), false);
    expect(press('KeyL', 'ctrl')).toBe('address');
    expect(press('ArrowLeft', 'alt')).toBe('back');
    expect(press('F5')).toBe('reload');
    expect(press('KeyI', 'primary', 'shift')).toBe('devtools');
  });
});

test('eventChord reads the modifiers as pressed', () => {
  const pressed = eventChord({ code: 'Tab', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true });
  expect(sameChord(pressed, chord(true, 'Tab', 'ctrl', 'shift'))).toBe(true);
});

test('chordsTakenFromPage lists each key once, app shortcuts included', () => {
  const closeTab = chord(true, 'KeyW', 'primary');
  const taken = chordsTakenFromPage([closeTab, chord(true, 'KeyR', 'primary')], true);
  expect(taken.filter((keys) => sameChord(keys, closeTab))).toHaveLength(1);
  expect(taken.filter((keys) => sameChord(keys, chord(true, 'KeyR', 'primary')))).toHaveLength(1);
});
