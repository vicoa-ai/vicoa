import { describe, expect, it } from 'vitest';
import {
  allGroups,
  closeTab,
  openBeside,
  openTab,
  sideVisible,
  splitWithTab,
  tabKey,
  type TabRef,
  type WorkspaceLayout,
} from './layout';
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

  it('shows a session beside History, one at a time while only looking', () => {
    const session = (instanceId: string): TabRef => ({ kind: 'session', instanceId });
    let panel = fixPanel(openTab(emptyPanel(false), { kind: 'history' }));
    panel = fixPanel(openTab(panel, session('a'), { preview: true }));
    panel = fixPanel(openTab(panel, session('b'), { preview: true }));
    expect(keys(panel)).toEqual(['history', 'session:b']);
    const [group] = allGroups(panel.root);
    panel = fixPanel(closeTab(panel, group.tabs[1].id));
    expect(keys(panel)).toEqual(['history']);
    expect(allGroups(panel.root)[0].activeTabId).toBe(group.tabs[0].id);
    expect(sideVisible(panel)).toBe(true);
  });

  const COMPOSER_OUTSIDE_LAYOUT = 'composer';
  const terminal = (terminalId: string): TabRef => ({ kind: 'terminal', terminalId });
  const groupKeys = (layout: WorkspaceLayout): string[][] =>
    allGroups(layout.root).map((g) => g.tabs.map((t) => tabKey(t.ref)));

  it('opens beside the composer as a tab in the panel, not a second column', () => {
    let panel = fixPanel(openTab(emptyPanel(false), { kind: 'files' }));
    panel = fixPanel(openBeside(panel, terminal('1'), COMPOSER_OUTSIDE_LAYOUT));
    expect(groupKeys(panel)).toEqual([['files', 'terminal:1']]);
    panel = fixPanel(openBeside(panel, terminal('2'), allGroups(panel.root)[0].id));
    expect(groupKeys(panel)).toEqual([['files', 'terminal:1', 'terminal:2']]);
  });

  it('fills the empty panel, shown or put away', () => {
    for (const hidden of [false, true]) {
      const panel = fixPanel(openBeside(emptyPanel(hidden), terminal('1'), COMPOSER_OUTSIDE_LAYOUT));
      expect(groupKeys(panel)).toEqual([['terminal:1']]);
      expect(sideVisible(panel)).toBe(true);
    }
  });

  it('brings back a panel put away, with what it held', () => {
    let panel = fixPanel(openTab(emptyPanel(false), { kind: 'files' }));
    panel = fixPanel(openBeside({ ...panel, sideHidden: true }, terminal('1'), COMPOSER_OUTSIDE_LAYOUT));
    expect(groupKeys(panel)).toEqual([['files', 'terminal:1']]);
    expect(sideVisible(panel)).toBe(true);
  });

  it('adds no column to a panel the user split', () => {
    let panel = fixPanel(openTab(openTab(emptyPanel(false), { kind: 'files' }), { kind: 'changes' }));
    const group = allGroups(panel.root)[0];
    panel = fixPanel(splitWithTab(panel, group.tabs[1].id, group.id, 'right'));
    panel = fixPanel(openBeside(panel, terminal('1'), COMPOSER_OUTSIDE_LAYOUT));
    expect(groupKeys(panel)).toEqual([['files'], ['changes', 'terminal:1']]);
  });
});
