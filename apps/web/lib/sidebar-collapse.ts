/**
 * Which sidebar groups are collapsed, remembered across restarts. Only the
 * rows the user changed from their default are stored, so a row that appears
 * later starts out as its kind does by default (a workspace row collapsed, a
 * project holding worktrees open), and changing a default later reaches every
 * row the user never touched.
 */

export const SIDEBAR_COLLAPSE_PREF = 'sidebar-collapsed-groups';

/** Row key → collapsed, for rows that differ from their default. */
export type CollapseOverrides = Readonly<Record<string, boolean>>;

/** The stored overrides, ignoring anything that isn't one. */
export function parseCollapseOverrides(raw: unknown): CollapseOverrides {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'boolean') out[key] = value;
  }
  return out;
}

export function isRowCollapsed(overrides: CollapseOverrides, key: string, collapsedByDefault: boolean): boolean {
  return overrides[key] ?? collapsedByDefault;
}

/** Flip a row; a row flipped back to its default is forgotten. */
export function toggleRowCollapsed(
  overrides: CollapseOverrides,
  key: string,
  collapsedByDefault: boolean,
): CollapseOverrides {
  const next: Record<string, boolean> = { ...overrides };
  const collapsed = !isRowCollapsed(overrides, key, collapsedByDefault);
  if (collapsed === collapsedByDefault) delete next[key];
  else next[key] = collapsed;
  return next;
}
