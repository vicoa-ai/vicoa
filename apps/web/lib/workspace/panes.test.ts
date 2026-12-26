import { describe, expect, it } from 'vitest';
import { allGroups, defaultLayout, isSideGroup, openBeside, setMaximized, toggleSide } from './layout';
import { firstPanes, nextPanes, paneState } from './panes';

const chatOnly = defaultLayout('s1');
const chatId = chatOnly.root.id;
const open = toggleSide(chatOnly);
const sideId = allGroups(open.root).find(isSideGroup)?.id ?? '';

describe('nextPanes', () => {
  it('slides the side panel in beside the chat', () => {
    const panes = nextPanes(firstPanes(chatOnly), open);
    expect(panes.slide).toBe(1);
    expect(panes.shown).toEqual(new Set([chatId, sideId]));
    expect(panes.leaving.size).toBe(0);
  });

  it('keeps a hidden side panel until it has slid out', () => {
    const hidden = toggleSide(open);
    const panes = nextPanes(firstPanes(open), hidden);
    expect(panes.slide).toBe(1);
    expect(paneState(panes, open.root)).toBe('shown');
    expect(panes.shown).toEqual(new Set([chatId]));
    expect(panes.leaving).toEqual(new Set([sideId]));
  });

  it('turns around when it is shown again on its way out', () => {
    const leaving = nextPanes(firstPanes(open), toggleSide(open));
    const back = nextPanes(leaving, open);
    expect(back.leaving.size).toBe(0);
    expect(back.slide).toBe(2);
  });

  it('slides the chat away behind a maximized panel', () => {
    const panes = nextPanes(firstPanes(open), setMaximized(open, sideId));
    expect(panes.leaving).toEqual(new Set([chatId]));
    expect(panes.slide).toBe(1);
  });

  it('is the same object when the panes did not change', () => {
    const panes = firstPanes(open);
    expect(nextPanes(panes, openBeside(open, { kind: 'files' }, chatId))).toBe(panes);
  });

  it('does not slide from one workspace to another', () => {
    const other = toggleSide(defaultLayout('s2'));
    const panes = nextPanes(firstPanes(chatOnly), other);
    expect(panes.slide).toBe(0);
    expect(panes.leaving.size).toBe(0);
  });
});
