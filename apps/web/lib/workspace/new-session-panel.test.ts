import { describe, expect, it } from 'vitest';
import { allGroups, closeTab, openTab, tabKey, type TabRef, type WorkspaceLayout } from './layout';
import { emptyPanel, fixPanel } from './new-session-panel';

const keys = (layout: WorkspaceLayout): string[] =>
  allGroups(layout.root).flatMap((g) => g.tabs.map((t) => tabKey(t.ref)));

describe('the new-session panel', () => {
  it('starts as one empty side group', () => {
    const panel = emptyPanel(false);
    expect(fixPanel(panel)).toEqual(panel);
    expect(keys(panel)).toEqual([]);
  });

  it('puts itself away when its last tab closes, keeping its width', () => {
    let panel: WorkspaceLayout = { ...emptyPanel(false), sideSize: 0.3 };
    panel = fixPanel(openTab(panel, { kind: 'files' }));
    expect(keys(panel)).toEqual(['files']);
    expect(panel.sideHidden).toBe(false);
    const tab = allGroups(panel.root)[0].tabs[0];
    panel = fixPanel(closeTab(panel, tab.id));
    expect(keys(panel)).toEqual([]);
    expect(panel.sideHidden).toBe(true);
    expect(panel.sideSize).toBe(0.3);
    expect(allGroups(panel.root)[0].side).toBe(true);
  });

  it('never holds a chat', () => {
    const chat: TabRef = { kind: 'chat', instanceId: 'a' };
    let panel = fixPanel(openTab(emptyPanel(false), { kind: 'files' }));
    panel = fixPanel(openTab(panel, chat));
    expect(keys(panel)).toEqual(['files']);
  });
});
