import { chord, type Chord } from '@/lib/browser/keys';
import { SHORTCUT_DEFS, getShortcutCombo, isPlainCombo, type ShortcutId } from '@/lib/desktop-shortcuts';

/** Web apps use ⌘K themselves, and it is a click away in the sidebar. */
const LEFT_TO_THE_PAGE: ReadonlySet<ShortcutId> = new Set<ShortcutId>(['open-search']);

export function appKeysInPages(mac: boolean): Chord[] {
  const shortcuts = SHORTCUT_DEFS.filter((def) => !LEFT_TO_THE_PAGE.has(def.id))
    .map((def) => getShortcutCombo(def.id))
    .filter((combo) => !isPlainCombo(combo))
    .map((combo) =>
      chord(
        mac,
        combo.code,
        ...(combo.meta ? (['primary'] as const) : []),
        ...(combo.alt ? (['alt'] as const) : []),
        ...(combo.shift ? (['shift'] as const) : []),
      ),
    );
  const sessions = Array.from({ length: 9 }, (_, i) => chord(mac, `Digit${i + 1}`, 'primary'));
  return [...shortcuts, ...sessions, chord(mac, 'Tab', 'ctrl'), chord(mac, 'Tab', 'ctrl', 'shift')];
}
