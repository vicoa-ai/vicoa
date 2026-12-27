import { z } from 'zod';
import type { PageWidth } from '@/lib/browser/page-width';

const STORAGE_KEY = 'vicoa.browser-tabs';
/** Closing a tab drops its record; this bounds those whose workspace went away. */
const MAX_TABS = 200;

const savedTabSchema = z.object({
  url: z.string().max(8192).regex(/^https?:\/\//i),
  title: z.string().max(500).nullable(),
  savedAt: z.number(),
  localhostIsThisComputer: z.literal(true).optional(),
  width: z.enum(['phone', 'tablet']).optional().catch(undefined),
});

export interface SavedTab {
  url: string;
  title: string | null;
  savedAt: number;
  localhostIsThisComputer?: true;
  width?: PageWidth;
}

export function parseSavedTabs(raw: string | null): Map<string, SavedTab> {
  const tabs = new Map<string, SavedTab>();
  if (raw === null) return tabs;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return tabs; // Not JSON: treat as absent.
  }
  const entries = z.record(z.unknown()).safeParse(json);
  if (!entries.success) return tabs;
  for (const [id, value] of Object.entries(entries.data)) {
    const tab = savedTabSchema.safeParse(value);
    if (tab.success) tabs.set(id, tab.data);
  }
  return tabs;
}

export function serializeSavedTabs(tabs: ReadonlyMap<string, SavedTab>): string {
  const latest = [...tabs].sort(([, a], [, b]) => b.savedAt - a.savedAt).slice(0, MAX_TABS);
  return JSON.stringify(
    Object.fromEntries(latest.map(([id, tab]) => [id, { ...tab, title: tab.title?.slice(0, 500) ?? null }])),
  );
}

export function readSavedTabs(): Map<string, SavedTab> {
  try {
    return parseSavedTabs(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return new Map(); // Storage blocked: tabs start blank.
  }
}

export function writeSavedTabs(tabs: ReadonlyMap<string, SavedTab>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, serializeSavedTabs(tabs));
  } catch {
    // Storage full or blocked: tabs just come back blank next time.
  }
}
