import { describe, expect, it } from 'vitest';
import { isRowCollapsed, parseCollapseOverrides, toggleRowCollapsed } from './sidebar-collapse';

describe('sidebar collapse overrides', () => {
  it('reads only boolean entries', () => {
    expect(parseCollapseOverrides({ a: true, b: false, c: 'yes', d: 1 })).toEqual({ a: true, b: false });
    expect(parseCollapseOverrides(null)).toEqual({});
    expect(parseCollapseOverrides(['a'])).toEqual({});
  });

  it('falls back to the default for a row never touched', () => {
    expect(isRowCollapsed({}, 'ws', true)).toBe(true);
    expect(isRowCollapsed({}, 'project', false)).toBe(false);
  });

  it('remembers a change and forgets a change undone', () => {
    const opened = toggleRowCollapsed({}, 'ws', true);
    expect(opened).toEqual({ ws: false });
    expect(isRowCollapsed(opened, 'ws', true)).toBe(false);
    expect(toggleRowCollapsed(opened, 'ws', true)).toEqual({});
  });
});
