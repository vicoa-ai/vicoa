import { describe, expect, it } from 'vitest';
import { draggedSidebar } from './use-sidebar-drag';

const BOUNDS = { min: 200, max: 480 };

describe('draggedSidebar', () => {
  it('follows the edge between the narrowest and the widest', () => {
    expect(draggedSidebar(300, false, BOUNDS)).toEqual({ inRail: false, width: 300 });
    expect(draggedSidebar(900, false, BOUNDS)).toEqual({ inRail: false, width: 480 });
  });

  it('stops at the narrowest before it goes to the rail', () => {
    expect(draggedSidebar(150, false, BOUNDS)).toEqual({ inRail: false, width: 200 });
    expect(draggedSidebar(119, false, BOUNDS).inRail).toBe(true);
  });

  it('needs more to come out of the rail than to go in', () => {
    expect(draggedSidebar(130, true, BOUNDS).inRail).toBe(true);
    expect(draggedSidebar(130, false, BOUNDS).inRail).toBe(false);
    expect(draggedSidebar(160, true, BOUNDS)).toEqual({ inRail: false, width: 200 });
  });
});
