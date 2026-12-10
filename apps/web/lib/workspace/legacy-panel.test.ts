import { describe, expect, it } from 'vitest';
import { activeTab, allGroups, findGroup, isSideGroup, sideVisible } from './layout';
import { layoutFromLegacyPanel } from './legacy-panel';

describe('layoutFromLegacyPanel', () => {
  it('carries nothing over from a closed panel with no files', () => {
    expect(layoutFromLegacyPanel('a', { open: false, lastTab: 'files', openFiles: [], activeFile: null })).toBeNull();
  });

  it("puts the panel's tab and files beside the chat, the active file in view", () => {
    const layout = layoutFromLegacyPanel('a', {
      open: true,
      lastTab: 'git',
      openFiles: [
        { path: 'src/a.ts', viewMode: 'edit' },
        { path: 'src/b.ts', viewMode: 'diff' },
      ],
      activeFile: 'src/b.ts',
    });
    if (!layout) throw new Error('expected a layout');
    const side = allGroups(layout.root).filter(isSideGroup);
    expect(side).toHaveLength(1);
    expect(side[0].tabs.map((t) => t.ref)).toEqual([
      { kind: 'changes' },
      { kind: 'file', path: 'src/a.ts', mode: 'edit' },
      { kind: 'file', path: 'src/b.ts', mode: 'diff' },
    ]);
    expect(side[0].tabs.every((t) => !t.preview)).toBe(true);
    expect(activeTab(side[0])?.ref).toEqual({ kind: 'file', path: 'src/b.ts', mode: 'diff' });
    expect(sideVisible(layout)).toBe(true);
    // The chat keeps the focus, as on arrival.
    expect(activeTab(findGroup(layout.root, layout.focusedGroupId) ?? side[0])?.ref).toEqual({ kind: 'chat', instanceId: 'a' });
  });

  it('keeps the files of a closed panel, with the side panel hidden', () => {
    const layout = layoutFromLegacyPanel('a', {
      open: false,
      lastTab: 'files',
      openFiles: [{ path: 'README.md', viewMode: 'edit' }],
      activeFile: null,
    });
    if (!layout) throw new Error('expected a layout');
    expect(sideVisible(layout)).toBe(false);
    const side = allGroups(layout.root).filter(isSideGroup);
    expect(activeTab(side[0])?.ref).toEqual({ kind: 'files' });
  });
});
