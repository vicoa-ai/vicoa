import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canBindShortcut,
  comboInline,
  comboKeycaps,
  combosEqual,
  findShortcutConflict,
  getShortcutCombo,
  isModifierCode,
  joinKeycaps,
  keycapForCode,
  matchesShortcut,
  SHORTCUT_DEFS,
} from './desktop-shortcuts';

// No window in the vitest node env, so all combos resolve to the defaults —
// which is exactly what these pure-logic tests want.

const keyEvent = (over: Partial<KeyboardEvent>): KeyboardEvent =>
  ({ code: '', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...over }) as KeyboardEvent;

/** Pin the platform for matchesShortcut's ⌘-vs-Ctrl branch. */
const usePlatform = (ua: 'Macintosh' | 'Windows NT 10.0') =>
  vi.stubGlobal('navigator', { userAgent: `Mozilla/5.0 (${ua})` });

afterEach(() => vi.unstubAllGlobals());

describe('matchesShortcut', () => {
  it('matches the default binding exactly (⌘ on mac)', () => {
    usePlatform('Macintosh');
    expect(matchesShortcut(keyEvent({ code: 'KeyD', metaKey: true, shiftKey: true }), 'open-diff')).toBe(true);
    expect(matchesShortcut(keyEvent({ code: 'KeyD', metaKey: true }), 'open-diff')).toBe(false);
    expect(matchesShortcut(keyEvent({ code: 'KeyD', shiftKey: true }), 'open-diff')).toBe(false);
  });

  it('treats Ctrl as the primary modifier on Windows/Linux', () => {
    usePlatform('Windows NT 10.0');
    expect(matchesShortcut(keyEvent({ code: 'BracketRight', ctrlKey: true }), 'session-next')).toBe(true);
  });

  it('leaves Ctrl+W alone on a Mac (it is the terminal delete-word, not close-tab)', () => {
    usePlatform('Macintosh');
    expect(matchesShortcut(keyEvent({ code: 'KeyW', ctrlKey: true }), 'terminal-close')).toBe(false);
    expect(matchesShortcut(keyEvent({ code: 'KeyW', metaKey: true }), 'terminal-close')).toBe(true);
  });

  it('closes the terminal on Ctrl+W on Windows, but not Win+W', () => {
    usePlatform('Windows NT 10.0');
    expect(matchesShortcut(keyEvent({ code: 'KeyW', ctrlKey: true }), 'terminal-close')).toBe(true);
    expect(matchesShortcut(keyEvent({ code: 'KeyW', metaKey: true }), 'terminal-close')).toBe(false);
  });

  it('rejects extra modifiers', () => {
    usePlatform('Macintosh');
    expect(matchesShortcut(keyEvent({ code: 'KeyW', metaKey: true, altKey: true }), 'terminal-close')).toBe(false);
  });
});

describe('shortcuts without ⌘/Ctrl', () => {
  const usePage = (openRole: string | null) =>
    vi.stubGlobal('document', { querySelector: (s: string) => (openRole && s.includes(openRole) ? {} : null) });
  const target = (tagName: string) => ({ tagName, closest: () => null }) as unknown as EventTarget;
  const shiftR = (over: Partial<KeyboardEvent> = {}) =>
    keyEvent({ code: 'KeyR', shiftKey: true, target: target('BODY'), ...over });

  it('fire while nothing on the page takes keys', () => {
    usePage(null);
    expect(matchesShortcut(shiftR(), 'session-rename')).toBe(true);
    expect(matchesShortcut(shiftR({ code: 'KeyA' }), 'session-archive-plain')).toBe(true);
    expect(matchesShortcut(shiftR({ shiftKey: false }), 'session-rename')).toBe(false);
    expect(matchesShortcut(shiftR({ ctrlKey: true }), 'session-rename')).toBe(false);
  });

  it('leave the key to a field being typed in', () => {
    usePage(null);
    expect(matchesShortcut(shiftR({ target: target('TEXTAREA') }), 'session-rename')).toBe(false);
  });

  it('leave the key to an open dialog, menu or list', () => {
    for (const role of ['dialog', 'menu', 'listbox']) {
      usePage(role);
      expect(matchesShortcut(shiftR(), 'session-rename'), role).toBe(false);
    }
  });

  it('do not hold back ⇧⌘A, which also works from the chat box', () => {
    usePlatform('Macintosh');
    usePage('dialog');
    const event = shiftR({ code: 'KeyA', metaKey: true, target: target('TEXTAREA') });
    expect(matchesShortcut(event, 'session-archive')).toBe(true);
    expect(matchesShortcut(event, 'session-archive-plain')).toBe(false);
  });
});

describe('canBindShortcut', () => {
  const plain = (code: string) => ({ code, meta: false, shift: false, alt: false });

  it('takes a bare letter only for a shortcut that ships without ⌘/Ctrl', () => {
    expect(canBindShortcut('session-rename', plain('KeyR'))).toBe(true);
    expect(canBindShortcut('session-rename', plain('Enter'))).toBe(false);
    expect(canBindShortcut('open-search', plain('KeyR'))).toBe(false);
  });

  it('takes any combo with ⌘/Ctrl or Alt', () => {
    expect(canBindShortcut('session-rename', { ...plain('Enter'), meta: true })).toBe(true);
    expect(canBindShortcut('open-search', { ...plain('KeyR'), alt: true })).toBe(true);
  });
});

describe('findShortcutConflict', () => {
  it('flags a combo already used by another shortcut', () => {
    const conflict = findShortcutConflict('terminal-new', getShortcutCombo('open-diff'));
    expect(conflict?.label).toBe('Open diff view');
  });

  it('flags the fixed ⌘1–9 jump range', () => {
    const conflict = findShortcutConflict('session-next', {
      code: 'Digit3', meta: true, shift: false, alt: false,
    });
    expect(conflict?.label).toContain('1st–9th');
  });

  it('allows a free combo and ignores the shortcut itself', () => {
    expect(findShortcutConflict('open-diff', getShortcutCombo('open-diff'))).toBeNull();
    expect(
      findShortcutConflict('open-diff', { code: 'KeyG', meta: true, shift: true, alt: false }),
    ).toBeNull();
  });
});

describe('keycap formatting', () => {
  it('maps codes to keycaps', () => {
    expect(keycapForCode('KeyD')).toBe('D');
    expect(keycapForCode('Digit7')).toBe('7');
    expect(keycapForCode('BracketRight')).toBe(']');
    expect(keycapForCode('Escape')).toBe('Esc');
  });

  it('orders modifiers ⌘ ⌥ ⇧ before the key on macOS', () => {
    usePlatform('Macintosh');
    expect(comboKeycaps({ code: 'KeyT', meta: true, shift: true, alt: true })).toEqual(['⌘', '⌥', '⇧', 'T']);
    expect(comboKeycaps(getShortcutCombo('session-prev'))).toEqual(['⌘', '[']);
  });

  it('spells modifiers as words on Windows/Linux', () => {
    usePlatform('Windows NT 10.0');
    expect(comboKeycaps({ code: 'KeyT', meta: true, shift: true, alt: true })).toEqual(['Ctrl', 'Alt', 'Shift', 'T']);
    expect(comboKeycaps(getShortcutCombo('session-prev'))).toEqual(['Ctrl', '[']);
  });

  it('renders inline hints per OS: ⌘L vs Ctrl+L', () => {
    usePlatform('Macintosh');
    expect(comboInline(getShortcutCombo('focus-chat'))).toBe('⌘L');
    usePlatform('Windows NT 10.0');
    expect(comboInline(getShortcutCombo('focus-chat'))).toBe('Ctrl+L');
  });

  it('joins fixed chords the same way: ⌃⇥ vs Ctrl+Tab', () => {
    usePlatform('Macintosh');
    expect(joinKeycaps(['⌃', '⇥'])).toBe('⌃⇥');
    usePlatform('Windows NT 10.0');
    expect(joinKeycaps(['Ctrl', 'Tab'])).toBe('Ctrl+Tab');
  });
});

describe('helpers', () => {
  it('combosEqual compares all fields', () => {
    const a = { code: 'KeyT', meta: true, shift: false, alt: false };
    expect(combosEqual(a, { ...a })).toBe(true);
    expect(combosEqual(a, { ...a, shift: true })).toBe(false);
  });

  it('isModifierCode recognizes bare modifiers', () => {
    expect(isModifierCode('MetaLeft')).toBe(true);
    expect(isModifierCode('ShiftRight')).toBe(true);
    expect(isModifierCode('KeyA')).toBe(false);
  });
});

describe('focus-mode bindings', () => {
  it('maximizes the focused group on ⌘E, with nothing left on the ` key', () => {
    usePlatform('Macintosh');
    // Every two-key chord on ` is spoken for: ⌘`/⇧⌘` never reach the app (macOS
    // window cycling) and a bare ⌥` is the dead-key grave accent, which typed a
    // ` into the open file instead of firing.
    expect(getShortcutCombo('focus-mode')).toEqual({
      code: 'KeyE', meta: true, shift: false, alt: false,
    });
    expect(matchesShortcut(keyEvent({ code: 'KeyE', metaKey: true }), 'focus-mode')).toBe(true);
    expect(matchesShortcut(keyEvent({ code: 'Backquote', altKey: true }), 'focus-mode')).toBe(false);
  });

  it('claims ⌘E on mac and Ctrl+E elsewhere, neither of which CodeMirror binds', () => {
    // CM's emacs-style Ctrl-a/e/k/… keymap is mac-only, and on mac our chord is
    // ⌘E — so the editor's line-end binding survives on both platforms.
    usePlatform('Macintosh');
    expect(matchesShortcut(keyEvent({ code: 'KeyE', ctrlKey: true }), 'focus-mode')).toBe(false);
    usePlatform('Windows NT 10.0');
    expect(matchesShortcut(keyEvent({ code: 'KeyE', ctrlKey: true }), 'focus-mode')).toBe(true);
  });
});

describe('default bindings', () => {
  it('no two defaults claim the same combo', () => {
    for (const def of SHORTCUT_DEFS) {
      const conflict = findShortcutConflict(def.id, def.defaultCombo);
      expect(conflict, `${def.label} collides with ${conflict?.label}`).toBeNull();
    }
  });

  it("leaves the editors' ⇧⌘ keys alone", () => {
    // The app's chords run first (capture phase), so one of these would take
    // the key from the file editor (delete line, select matches, undo, redo,
    // matching bracket) or the rich text editor (quote, strikethrough, lists).
    const editorKeys = new Set([
      'KeyK', 'KeyL', 'KeyU', 'KeyZ', 'Backslash', 'KeyB', 'KeyS', 'Digit7', 'Digit8', 'Digit9',
    ]);
    for (const def of SHORTCUT_DEFS) {
      const { code, meta, shift, alt } = def.defaultCombo;
      const taken = meta && shift && !alt && editorKeys.has(code);
      expect(taken, `${def.label} takes an editor's key`).toBe(false);
    }
  });
});
