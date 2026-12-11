import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  DEFAULT_HIDDEN_NAV_ITEMS,
  SIDEBAR_NAV_ITEMS,
  hiddenSidebarNavItems,
  isSidebarNavItemHidden,
  isSidebarNavItemHiddenByDefault,
  setSidebarNavItemHidden,
} from './sidebar-nav-pref';

const KEY = 'sidebar-hidden-nav-items';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
    removeItem: (k: string) => { m.delete(k); },
    clear: () => { m.clear(); },
    key: (i: number) => Array.from(m.keys())[i] ?? null,
    get length() { return m.size; },
  } as Storage;
}

let storage: Storage;

beforeEach(() => {
  storage = memoryStorage();
  // No __VICOA_SETTINGS__ — the web/localStorage path of desktop-prefs.
  vi.stubGlobal('window', { localStorage: storage, dispatchEvent: () => true });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sidebar nav visibility', () => {
  test('Agents and Skills start hidden, every other row is shown', () => {
    expect(Array.from(hiddenSidebarNavItems())).toEqual(['agents', 'skills']);
    for (const item of SIDEBAR_NAV_ITEMS) {
      const startsHidden = item.id === 'agents' || item.id === 'skills';
      expect(isSidebarNavItemHidden(item.id)).toBe(startsHidden);
      expect(isSidebarNavItemHiddenByDefault(item.id)).toBe(startsHidden);
    }
    expect(DEFAULT_HIDDEN_NAV_ITEMS).toEqual(['agents', 'skills']);
  });

  test('reading the defaults writes nothing', () => {
    hiddenSidebarNavItems();
    expect(storage.getItem(KEY)).toBeNull();
  });

  test('hiding and re-showing a row round-trips', () => {
    setSidebarNavItemHidden('automations', true);
    expect(isSidebarNavItemHidden('automations')).toBe(true);
    expect(isSidebarNavItemHidden('tasks')).toBe(false);

    setSidebarNavItemHidden('automations', false);
    expect(isSidebarNavItemHidden('automations')).toBe(false);
  });

  test('toggling one row keeps the defaults that were never touched', () => {
    setSidebarNavItemHidden('search', true);
    expect(Array.from(hiddenSidebarNavItems())).toEqual(['agents', 'skills', 'search']);
  });

  test('showing a hidden-by-default row sticks', () => {
    setSidebarNavItemHidden('agents', false);
    expect(isSidebarNavItemHidden('agents')).toBe(false);
    expect(isSidebarNavItemHidden('skills')).toBe(true);
  });

  test('hidden ids are stored in sidebar order', () => {
    setSidebarNavItemHidden('search', true);
    setSidebarNavItemHidden('tasks', true);
    expect(JSON.parse(storage.getItem(KEY) as string)).toEqual([
      'tasks',
      'agents',
      'skills',
      'search',
    ]);
  });

  test('showing every row is stored as an empty list, not as the defaults', () => {
    setSidebarNavItemHidden('agents', false);
    setSidebarNavItemHidden('skills', false);
    expect(JSON.parse(storage.getItem(KEY) as string)).toEqual([]);
    expect(hiddenSidebarNavItems().size).toBe(0);
  });

  test('a saved choice wins over the defaults, including for an existing account', () => {
    storage.setItem(KEY, JSON.stringify(['search']));
    expect(Array.from(hiddenSidebarNavItems())).toEqual(['search']);
    expect(isSidebarNavItemHidden('agents')).toBe(false);
    expect(isSidebarNavItemHidden('skills')).toBe(false);
  });

  test('unknown stored ids are ignored, not written back', () => {
    storage.setItem(KEY, JSON.stringify(['kanban', 'skills']));
    expect(Array.from(hiddenSidebarNavItems())).toEqual(['skills']);
    // A row this build does not know about stays untouched until something
    // else is toggled, so downgrading keeps the setting.
    expect(JSON.parse(storage.getItem(KEY) as string)).toEqual(['kanban', 'skills']);
  });

  test('a malformed value falls back to the defaults', () => {
    storage.setItem(KEY, JSON.stringify('skills'));
    expect(Array.from(hiddenSidebarNavItems())).toEqual(['agents', 'skills']);
  });
});
