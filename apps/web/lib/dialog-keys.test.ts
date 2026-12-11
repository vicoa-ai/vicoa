import { describe, expect, it } from 'vitest';

import { dialogKeyAction, type DialogKeyEvent } from './dialog-keys';

const press = (over: Partial<DialogKeyEvent>): DialogKeyEvent => ({
  key: 'Enter',
  repeat: false,
  composing: false,
  modified: false,
  inside: true,
  handled: false,
  ownsEnter: false,
  popperOpen: false,
  ...over,
});

describe('dialogKeyAction', () => {
  it('Enter confirms and Escape cancels', () => {
    expect(dialogKeyAction(press({ key: 'Enter' }))).toBe('confirm');
    expect(dialogKeyAction(press({ key: 'Escape' }))).toBe('cancel');
  });

  it('leaves other keys alone', () => {
    expect(dialogKeyAction(press({ key: 'a' }))).toBe('pass');
    expect(dialogKeyAction(press({ key: 'Tab', inside: false }))).toBe('pass');
  });

  it('lets a focused field, button or link keep its own Enter', () => {
    expect(dialogKeyAction(press({ ownsEnter: true }))).toBe('pass');
    // Escape still closes from a field.
    expect(dialogKeyAction(press({ key: 'Escape', ownsEnter: true }))).toBe('cancel');
  });

  it('leaves a key something inside the dialog already handled', () => {
    expect(dialogKeyAction(press({ handled: true }))).toBe('pass');
    expect(dialogKeyAction(press({ key: 'Escape', handled: true }))).toBe('pass');
  });

  it('never acts mid IME composition', () => {
    expect(dialogKeyAction(press({ composing: true }))).toBe('pass');
    expect(dialogKeyAction(press({ key: 'Escape', composing: true }))).toBe('pass');
    expect(dialogKeyAction(press({ composing: true, inside: false }))).toBe('pass');
  });

  it('yields to an open menu or popover', () => {
    expect(dialogKeyAction(press({ popperOpen: true }))).toBe('pass');
    expect(dialogKeyAction(press({ key: 'Escape', popperOpen: true, inside: false }))).toBe('pass');
  });

  it('does not confirm on a held or modified Enter', () => {
    expect(dialogKeyAction(press({ repeat: true }))).toBe('pass');
    expect(dialogKeyAction(press({ modified: true }))).toBe('pass');
  });

  it('takes keys aimed at the page behind the dialog', () => {
    // Focus left on the opener or the chat box: the dialog acts on them, even
    // though that element would otherwise own Enter.
    expect(dialogKeyAction(press({ inside: false, ownsEnter: true }))).toBe('confirm');
    expect(dialogKeyAction(press({ key: 'Escape', inside: false }))).toBe('cancel');
    // Not a confirm, but the page must not get it either (no message sent).
    expect(dialogKeyAction(press({ inside: false, modified: true }))).toBe('block');
    expect(dialogKeyAction(press({ inside: false, repeat: true }))).toBe('block');
  });
});
