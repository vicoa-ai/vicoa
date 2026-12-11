'use client';

/**
 * Visibility preferences for the sidebar's fixed rows: the nav rows at the top
 * (New Session, Tasks, Automations, Agents, Skills, Search) and the plan-usage
 * row above the account (Usage). Not everyone uses all of them, so each can be
 * hidden from Settings → Appearance; the session list between them is always
 * shown.
 *
 * Stored as the list of *hidden* ids, so a row added later shows up for existing
 * users. An absent key means "never chose" and the defaults apply; showing every
 * row is stored as an empty list so it doesn't snap back to them. Persisted via
 * the desktop settings bridge (falls back to localStorage on web), with a
 * same-document event to keep the sidebar and the settings toggles in sync —
 * the native `storage` event only fires cross-tab. Same shape as
 * `mobile-sidebar-pref`, which still owns the separate "Vicoa Mobile" row.
 */

import { useEffect, useState } from 'react';
import { getPref, setPref } from './desktop-prefs';

const HIDDEN_ITEMS_KEY = 'sidebar-hidden-nav-items';
const CHANGE_EVENT = 'vicoa:sidebar-nav-pref';

export type SidebarNavItemId =
  | 'new-session'
  | 'tasks'
  | 'automations'
  | 'agents'
  | 'skills'
  | 'search'
  | 'usage';

/** Rendered in sidebar order; the settings list reuses it. */
export const SIDEBAR_NAV_ITEMS: ReadonlyArray<{
  id: SidebarNavItemId;
  label: string;
  description: string;
}> = [
  { id: 'new-session', label: 'New Session', description: 'Start a session from the sidebar' },
  { id: 'tasks', label: 'Tasks', description: 'Your task backlog' },
  { id: 'automations', label: 'Automations', description: 'Scheduled agent runs' },
  { id: 'agents', label: 'Agents', description: 'Saved agent presets' },
  { id: 'skills', label: 'Skills', description: 'Agent skills installed on your machines' },
  { id: 'search', label: 'Search', description: 'Search sessions, tasks and automations' },
  { id: 'usage', label: 'Usage', description: 'Plan limits of the agents on your machines' },
];

const KNOWN_IDS = new Set<string>(SIDEBAR_NAV_ITEMS.map((item) => item.id));

/** Rows that start hidden: for people who already know they want them. */
export const DEFAULT_HIDDEN_NAV_ITEMS: ReadonlyArray<SidebarNavItemId> = ['agents', 'skills'];

export function isSidebarNavItemHiddenByDefault(id: SidebarNavItemId): boolean {
  return DEFAULT_HIDDEN_NAV_ITEMS.includes(id);
}

/**
 * Ids the user has hidden, or the defaults when they never chose. Unknown entries
 * (a row removed in a later build) are dropped on read rather than written back,
 * so downgrading keeps its setting.
 */
export function hiddenSidebarNavItems(): Set<SidebarNavItemId> {
  const stored = getPref<unknown>(HIDDEN_ITEMS_KEY);
  if (!Array.isArray(stored)) return new Set(DEFAULT_HIDDEN_NAV_ITEMS);
  return new Set(
    stored.filter((id): id is SidebarNavItemId => typeof id === 'string' && KNOWN_IDS.has(id)),
  );
}

export function isSidebarNavItemHidden(id: SidebarNavItemId): boolean {
  return hiddenSidebarNavItems().has(id);
}

export function setSidebarNavItemHidden(id: SidebarNavItemId, hidden: boolean): void {
  const next = hiddenSidebarNavItems();
  if (hidden) next.add(id);
  else next.delete(id);
  // Always write the list, even an empty one: empty means "show everything",
  // absent means "defaults". Keep the stored order stable so the file diff stays
  // readable.
  const ids = SIDEBAR_NAV_ITEMS.filter((item) => next.has(item.id)).map((item) => item.id);
  setPref(HIDDEN_ITEMS_KEY, ids);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
}

/** Reactive read: re-renders when the preference changes in this document. */
export function useHiddenSidebarNavItems(): Set<SidebarNavItemId> {
  // The defaults on the first render, so SSR agrees with the first client paint
  // and a hidden row never flashes in; the stored choice lands post-mount.
  const [hidden, setHidden] = useState<Set<SidebarNavItemId>>(
    () => new Set(DEFAULT_HIDDEN_NAV_ITEMS),
  );
  useEffect(() => {
    const read = () => setHidden(hiddenSidebarNavItems());
    read();
    window.addEventListener(CHANGE_EVENT, read);
    return () => window.removeEventListener(CHANGE_EVENT, read);
  }, []);
  return hidden;
}

/**
 * Whether one row is shown, or null until the preference has been read. A row
 * that does work of its own while shown (Usage polls the machines) waits for
 * the real answer instead of starting on the first render's default.
 */
export function useSidebarNavItemShown(id: SidebarNavItemId): boolean | null {
  const [shown, setShown] = useState<boolean | null>(null);
  useEffect(() => {
    const read = () => setShown(!isSidebarNavItemHidden(id));
    read();
    window.addEventListener(CHANGE_EVENT, read);
    return () => window.removeEventListener(CHANGE_EVENT, read);
  }, [id]);
  return shown;
}
