/**
 * Desktop keyboard shortcuts: definitions, user overrides, and matching.
 *
 * The handlers (desktop sidebar, files/git panel) match key events through
 * `matchesShortcut`, and the settings page records overrides through
 * `setShortcutOverride` — so a rebind takes effect immediately, no reload.
 * Overrides persist in localStorage; the module keeps an in-memory cache
 * invalidated via a window event so keydown paths never re-parse JSON.
 *
 * `meta` on a combo means "the primary modifier", which differs by OS: ⌘ on
 * macOS, Ctrl on Windows/Linux. One binding, the platform-appropriate key —
 * so ⌘W closes a terminal tab on a Mac while Ctrl+W is left alone (it's the
 * terminal's own delete-word), and Ctrl+W closes it on Windows/Linux.
 */

import { eventChord, pageCommand } from '@/lib/browser/keys';
import { getPref, setPref } from '@/lib/desktop-prefs';
import { isEditableTarget } from '@/lib/editable-target';
import { getDesktopPlatform } from '@/lib/runtime-config';

export interface ShortcutCombo {
  /** KeyboardEvent.code of the non-modifier key, e.g. 'KeyT', 'BracketRight'. */
  code: string;
  meta: boolean;
  shift: boolean;
  alt: boolean;
}

export type ShortcutId =
  | 'open-search'
  | 'open-file-search'
  | 'open-settings'
  | 'session-next'
  | 'session-prev'
  | 'session-new'
  | 'chat-new'
  | 'session-rename'
  | 'session-archive'
  | 'session-archive-plain'
  | 'focus-chat'
  | 'find-in-page'
  | 'open-diff'
  | 'open-files'
  | 'open-tasks'
  | 'browser-new'
  | 'focus-mode'
  | 'split-right'
  | 'terminal-new'
  | 'terminal-close'
  | 'terminal-focus';

export interface ShortcutDef {
  id: ShortcutId;
  section: string;
  label: string;
  defaultCombo: ShortcutCombo;
}

export const SHORTCUT_DEFS: ShortcutDef[] = [
  {
    id: 'open-search',
    section: 'General',
    label: 'Search workspace',
    defaultCombo: { code: 'KeyK', meta: true, shift: false, alt: false },
  },
  {
    id: 'open-settings',
    section: 'General',
    label: 'Open settings',
    defaultCombo: { code: 'Comma', meta: true, shift: false, alt: false },
  },
  {
    id: 'session-next',
    section: 'Sessions',
    label: 'Next session (below)',
    defaultCombo: { code: 'BracketRight', meta: true, shift: false, alt: false },
  },
  {
    id: 'session-prev',
    section: 'Sessions',
    label: 'Previous session (above)',
    defaultCombo: { code: 'BracketLeft', meta: true, shift: false, alt: false },
  },
  {
    id: 'session-new',
    section: 'Sessions',
    label: 'New session',
    defaultCombo: { code: 'KeyN', meta: true, shift: false, alt: false },
  },
  {
    id: 'chat-new',
    section: 'Sessions',
    label: 'New chat tab',
    defaultCombo: { code: 'KeyN', meta: true, shift: true, alt: false },
  },
  {
    id: 'session-rename',
    section: 'Sessions',
    // No ⇧⌘R twin: that is Force Reload in the browser and the desktop menu.
    label: 'Rename current session (when not typing)',
    defaultCombo: { code: 'KeyR', meta: false, shift: true, alt: false },
  },
  {
    id: 'session-archive',
    section: 'Sessions',
    label: 'Archive current session',
    defaultCombo: { code: 'KeyA', meta: true, shift: true, alt: false },
  },
  {
    id: 'session-archive-plain',
    section: 'Sessions',
    label: 'Archive current session (when not typing)',
    defaultCombo: { code: 'KeyA', meta: false, shift: true, alt: false },
  },
  {
    id: 'focus-chat',
    section: 'Chat',
    label: 'Focus chat input',
    defaultCombo: { code: 'KeyL', meta: true, shift: false, alt: false },
  },
  {
    id: 'find-in-page',
    section: 'Chat',
    // Replaces the browser's native ⌘F. Context-aware: searches the whole
    // loaded transcript (which virtualization hides from native find) when the
    // chat is focused, or the open file / git diff when the files panel is.
    label: 'Find in view (chat or file)',
    defaultCombo: { code: 'KeyF', meta: true, shift: false, alt: false },
  },
  {
    id: 'open-diff',
    section: 'Code review',
    label: 'Open diff view',
    defaultCombo: { code: 'KeyD', meta: true, shift: true, alt: false },
  },
  {
    id: 'open-files',
    section: 'Files',
    label: 'Open files tab',
    defaultCombo: { code: 'KeyF', meta: true, shift: true, alt: false },
  },
  {
    id: 'open-file-search',
    section: 'Files',
    // Quick-open a file by name (VS Code's ⌘P). Overrides the browser's native
    // ⌘P print in-session; only active while viewing a session whose machine is
    // online, since the finder reads the live project index off the daemon.
    label: 'Search files by name',
    defaultCombo: { code: 'KeyP', meta: true, shift: false, alt: false },
  },
  // Panel tab cycling is Ctrl+Tab / Ctrl+Shift+Tab — a fixed, cross-platform
  // binding handled directly by the workspace. It isn't rebindable here because
  // this combo model has no Control modifier (only the per-platform "primary"
  // ⌘/Ctrl), so it can't represent literal Ctrl+Tab on macOS.
  {
    id: 'open-tasks',
    section: 'Panel',
    // ⇧⌘K would read better, but the file editor deletes a line with it;
    // ⇧⌘B and ⇧⌘S are the rich text editor's quote and strikethrough.
    label: 'Open tasks tab',
    defaultCombo: { code: 'KeyO', meta: true, shift: true, alt: false },
  },
  {
    id: 'browser-new',
    section: 'Panel',
    label: 'New browser tab',
    defaultCombo: { code: 'KeyB', meta: true, shift: true, alt: false },
  },
  {
    id: 'focus-mode',
    section: 'Panel',
    // The focused group fills the workspace, and the same keys put it back.
    // The id keeps its old name so a binding the user recorded still applies.
    //
    // ⌘E, and deliberately nothing on the ` key: it has no two-key chord left. ⌘` and ⇧⌘` are macOS's "move focus to next/previous
    // window", swallowed before the app sees the keydown, and a bare ⌥` is the
    // US layout's dead-key grave accent, which typed a literal ` into the open
    // file instead of firing. ⌘E is two keys under one hand, emits no character
    // with ⌘ held, and is claimed by nothing else: not macOS, not this list, not
    // the desktop shell's menu roles, and not any CodeMirror keymap the editor
    // loads (Mod-e is unbound, and CM's Ctrl-e line-end binding is macOS-only,
    // where our chord is ⌘E rather than Ctrl+E).
    label: 'Maximize the focused group',
    defaultCombo: { code: 'KeyE', meta: true, shift: false, alt: false },
  },
  {
    id: 'split-right',
    section: 'Panel',
    // Tabs and split view: the focused tab leaves its group for a new one on
    // the right (the tab is the only one of its kind, so it moves rather than
    // being copied).
    label: 'Move tab to a new split on the right',
    defaultCombo: { code: 'Backslash', meta: true, shift: false, alt: false },
  },
  {
    id: 'terminal-new',
    section: 'Terminal',
    label: 'New terminal tab',
    defaultCombo: { code: 'KeyT', meta: true, shift: true, alt: false },
  },
  {
    id: 'terminal-close',
    section: 'Terminal',
    label: 'Close terminal tab (when terminal focused)',
    defaultCombo: { code: 'KeyW', meta: true, shift: false, alt: false },
  },
  {
    id: 'terminal-focus',
    section: 'Terminal',
    label: 'Focus terminal (opens one if needed)',
    defaultCombo: { code: 'KeyJ', meta: true, shift: false, alt: false },
  },
];

const STORAGE_KEY = 'desktop-shortcut-overrides';
const CHANGE_EVENT = 'vicoa:shortcuts-changed';

type Overrides = Partial<Record<ShortcutId, ShortcutCombo>>;

let overridesCache: Overrides | null = null;

function isValidCombo(value: unknown): value is ShortcutCombo {
  if (typeof value !== 'object' || value === null) return false;
  const combo = value as Record<string, unknown>;
  return (
    typeof combo.code === 'string' &&
    typeof combo.meta === 'boolean' &&
    typeof combo.shift === 'boolean' &&
    typeof combo.alt === 'boolean'
  );
}

function loadOverrides(): Overrides {
  if (overridesCache !== null) return overridesCache;
  if (typeof window === 'undefined') return {};
  const parsed: Overrides = {};
  const data = getPref<Record<string, unknown>>(STORAGE_KEY);
  if (typeof data === 'object' && data !== null) {
    for (const def of SHORTCUT_DEFS) {
      const combo = data[def.id];
      if (isValidCombo(combo)) parsed[def.id] = combo;
    }
  }
  overridesCache = parsed;
  return parsed;
}

function saveOverrides(overrides: Overrides): void {
  overridesCache = overrides;
  setPref(STORAGE_KEY, Object.keys(overrides).length === 0 ? null : overrides);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function getShortcutCombo(id: ShortcutId): ShortcutCombo {
  const def = SHORTCUT_DEFS.find((d) => d.id === id)!;
  return loadOverrides()[id] ?? def.defaultCombo;
}

export function isShortcutOverridden(id: ShortcutId): boolean {
  return loadOverrides()[id] !== undefined;
}

export function setShortcutOverride(id: ShortcutId, combo: ShortcutCombo): void {
  const def = SHORTCUT_DEFS.find((d) => d.id === id)!;
  const next = { ...loadOverrides() };
  if (combosEqual(combo, def.defaultCombo)) {
    delete next[id];
  } else {
    next[id] = combo;
  }
  saveOverrides(next);
}

export function clearShortcutOverride(id: ShortcutId): void {
  const next = { ...loadOverrides() };
  delete next[id];
  saveOverrides(next);
}

/** Re-render hook point for the settings UI. Returns an unsubscribe fn. */
export function subscribeShortcuts(callback: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, callback);
  return () => window.removeEventListener(CHANGE_EVENT, callback);
}

export function combosEqual(a: ShortcutCombo, b: ShortcutCombo): boolean {
  return a.code === b.code && a.meta === b.meta && a.shift === b.shift && a.alt === b.alt;
}

/**
 * Is the OS's "primary" modifier ⌘ (macOS) rather than Ctrl (Windows/Linux)?
 * Prefers Electron's real `process.platform`; falls back to the UA on plain
 * web. Unknown (SSR/tests) resolves to non-mac, so Ctrl is the primary.
 */
export function isMacPlatform(): boolean {
  const electronPlatform = getDesktopPlatform();
  if (electronPlatform !== null) return electronPlatform === 'darwin';
  if (typeof navigator !== 'undefined') return /Mac/i.test(navigator.userAgent);
  return false;
}

export function isPlainCombo(combo: ShortcutCombo): boolean {
  return !combo.meta && !combo.alt;
}

function pageTakesKeys(event: KeyboardEvent): boolean {
  return (
    isEditableTarget(event.target) ||
    document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]') !== null
  );
}

export const BROWSER_TAB_ATTR = 'data-browser-tab';
export const ADDRESS_BAR_ATTR = 'data-address-bar';

export const RICH_EDITOR_ATTR = 'data-rich-editor';
const RICH_EDITOR_QUOTE: ShortcutCombo = { code: 'KeyB', meta: true, shift: true, alt: false };

function isInside(target: EventTarget | null, attr: string): boolean {
  if (!target || !('closest' in target) || typeof target.closest !== 'function') return false;
  return Boolean(target.closest(`[${attr}]`));
}

function browserTabTakes(event: KeyboardEvent, mac: boolean): boolean {
  if (!isInside(event.target, BROWSER_TAB_ATTR)) return false;
  const command = pageCommand(eventChord(event), mac);
  return command !== null && !(command === 'address' && isInside(event.target, ADDRESS_BAR_ATTR));
}

function richEditorTakes(event: KeyboardEvent, combo: ShortcutCombo): boolean {
  return combosEqual(combo, RICH_EDITOR_QUOTE) && isInside(event.target, RICH_EDITOR_ATTR);
}

/**
 * Without ⌘/Ctrl or Alt only a letter will do: Enter and Space press the
 * focused button, Space and the arrows scroll the page.
 */
export function canBindShortcut(id: ShortcutId, combo: ShortcutCombo): boolean {
  if (!isPlainCombo(combo)) return true;
  const def = SHORTCUT_DEFS.find((d) => d.id === id);
  return !!def && isPlainCombo(def.defaultCombo) && /^Key[A-Z]$/.test(combo.code);
}

/**
 * Does this key event exactly match the shortcut's current binding? A plain
 * combo (no ⌘/Ctrl or Alt) matches only while nothing else takes keys.
 */
export function matchesShortcut(event: KeyboardEvent, id: ShortcutId): boolean {
  const combo = getShortcutCombo(id);
  const mac = isMacPlatform();
  // The primary modifier is ⌘ on mac, Ctrl elsewhere. The *other* one is never
  // part of a binding — so a Mac's Ctrl+W (delete-word) never fires a ⌘ combo,
  // and Windows' Win+W never fires a Ctrl combo.
  const primaryPressed = mac ? event.metaKey : event.ctrlKey;
  const secondaryPressed = mac ? event.ctrlKey : event.metaKey;
  return (
    event.code === combo.code &&
    primaryPressed === combo.meta &&
    !secondaryPressed &&
    event.shiftKey === combo.shift &&
    event.altKey === combo.alt &&
    !(isPlainCombo(combo) && pageTakesKeys(event)) &&
    !browserTabTakes(event, mac) &&
    !richEditorTakes(event, combo)
  );
}

/**
 * The customizable shortcut (≠ excludeId) whose current binding equals
 * `combo`, or the fixed ⌘1–9 jump range — used to refuse conflicting rebinds.
 */
export function findShortcutConflict(
  excludeId: ShortcutId,
  combo: ShortcutCombo,
): { label: string } | null {
  if (combo.meta && !combo.shift && !combo.alt && /^Digit[1-9]$/.test(combo.code)) {
    return { label: 'Go to the 1st–9th session' };
  }
  for (const def of SHORTCUT_DEFS) {
    if (def.id === excludeId) continue;
    if (combosEqual(getShortcutCombo(def.id), combo)) return { label: def.label };
  }
  return null;
}

const MODIFIER_CODES = new Set([
  'MetaLeft', 'MetaRight',
  'ControlLeft', 'ControlRight',
  'ShiftLeft', 'ShiftRight',
  'AltLeft', 'AltRight',
  'CapsLock', 'Fn', 'FnLock',
]);

export function isModifierCode(code: string): boolean {
  return MODIFIER_CODES.has(code);
}

/** Human keycap for a KeyboardEvent.code ('KeyD' → 'D', 'BracketRight' → ']'). */
export function keycapForCode(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  const named: Record<string, string> = {
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    Space: 'Space',
    Enter: '⏎',
    Backspace: '⌫',
    Delete: '⌦',
    Tab: '⇥',
    Escape: 'Esc',
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Home: '↖',
    End: '↘',
    PageUp: '⇞',
    PageDown: '⇟',
  };
  return named[code] ?? code;
}

/**
 * Combo → ordered keycap labels for this OS: ['⌘', '⇧', 'D'] on macOS,
 * ['Ctrl', 'Shift', 'D'] on Windows/Linux (matching what actually fires).
 */
export function comboKeycaps(combo: ShortcutCombo): string[] {
  const modifiers = modifierKeycaps();
  const keys: string[] = [];
  if (combo.meta) keys.push(modifiers.meta);
  if (combo.alt) keys.push(modifiers.alt);
  if (combo.shift) keys.push(modifiers.shift);
  keys.push(keycapForCode(combo.code));
  return keys;
}

/** The modifier keycaps for this OS: ⌘ ⌥ ⇧ on macOS, Ctrl Alt Shift elsewhere. */
export function modifierKeycaps(): { meta: string; alt: string; shift: string } {
  return isMacPlatform()
    ? { meta: '⌘', alt: '⌥', shift: '⇧' }
    : { meta: 'Ctrl', alt: 'Alt', shift: 'Shift' };
}

/**
 * Combo as a single inline hint string: '⌘L' on macOS (glyphs run together),
 * 'Ctrl+L' on Windows/Linux (word modifiers joined with '+').
 */
export function comboInline(combo: ShortcutCombo): string {
  return joinKeycaps(comboKeycaps(combo));
}

export function joinKeycaps(keys: string[]): string {
  return isMacPlatform() ? keys.join('') : keys.join('+');
}
