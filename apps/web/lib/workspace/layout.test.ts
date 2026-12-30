import { describe, expect, it } from 'vitest';
import {
  LAYOUT_VERSION,
  activateTab,
  allGroups,
  carrySidePanel,
  closeTab,
  defaultLayout,
  emptyGroup,
  ensureChat,
  findTabByKey,
  focusedChatId,
  fixLayout,
  groupRects,
  isSideGroup,
  moveTab,
  normalizeRoot,
  openBeside,
  openInGroup,
  openNewChat,
  openTab,
  pinTab,
  pruneTabs,
  resizeSplit,
  setMaximized,
  showNewChat,
  sideGroups,
  sideVisible,
  splitWith,
  splitWithTab,
  startChat,
  takeChatPlace,
  tabKey,
  toggleSide,
  updateTabRef,
  visibleRoot,
  type Group,
  type LayoutNode,
  type TabRef,
  type WorkspaceLayout,
} from './layout';

const chat = (instanceId: string): TabRef => ({ kind: 'chat', instanceId });
const file = (path: string, mode: 'edit' | 'diff' = 'edit'): TabRef => ({ kind: 'file', path, mode });
const task = (taskId: string): TabRef => ({ kind: 'task', taskId });
const session = (instanceId: string): TabRef => ({ kind: 'session', instanceId });
const localSession = (nativeId: string): TabRef => ({
  kind: 'local-session',
  machineId: 'm1',
  agent: 'claude',
  nativeId,
  title: 'Fix the cart',
});

/** The root, which the test expects to be a lone group. */
function rootGroup(layout: WorkspaceLayout): Group {
  if (layout.root.type !== 'group') throw new Error('expected the root to be a group');
  return layout.root;
}

/** The tree as nested arrays of tab keys, for readable assertions. */
function shape(node: LayoutNode): unknown {
  if (node.type === 'group') return node.tabs.map((t) => tabKey(t.ref));
  return { [node.direction]: node.children.map(shape) };
}

function groupOf(layout: WorkspaceLayout, key: string): Group {
  const hit = findTabByKey(layout.root, key);
  if (!hit) throw new Error(`no tab ${key}`);
  return hit.group;
}

function chatGroupId(layout: WorkspaceLayout): string {
  return groupOf(layout, 'chat:a').id;
}

function activeTabKey(layout: WorkspaceLayout, groupId: string): string | null {
  const group = allGroups(layout.root).find((g) => g.id === groupId);
  const tab = group?.tabs.find((t) => t.id === group.activeTabId);
  return tab ? tabKey(tab.ref) : null;
}

describe('defaultLayout', () => {
  it('is one group with the chat, focused, side panel not hidden', () => {
    const layout = defaultLayout('a');
    expect(shape(layout.root)).toEqual(['chat:a']);
    expect(layout.focusedGroupId).toBe(layout.root.id);
    expect(sideVisible(layout)).toBe(false);
  });
});

describe('openTab', () => {
  it('adds after the active tab and activates it', () => {
    let layout = defaultLayout('a');
    layout = openTab(layout, task('t1'));
    layout = activateTab(layout, groupOf(layout, 'chat:a').tabs[0].id);
    layout = openTab(layout, task('t2'));
    expect(shape(layout.root)).toEqual(['chat:a', 'task:t2', 'task:t1']);
    const group = groupOf(layout, 'task:t2');
    expect(group.activeTabId).toBe(group.tabs[1].id);
  });

  it('compares a diff opened again with what its last list compares with', () => {
    const branchBase = { commit: 'abc1234', branch: 'origin/main' };
    const shown = (l: WorkspaceLayout) => findTabByKey(l.root, 'file:diff:a.ts')?.tab.ref;
    const uncommitted = file('a.ts', 'diff');
    const againstBranch: TabRef = { kind: 'file', path: 'a.ts', mode: 'diff', baseRef: branchBase };
    const againstStaged: TabRef = { kind: 'file', path: 'a.ts', mode: 'diff', baseRef: 'index' };

    let layout = openTab(defaultLayout('a'), uncommitted);
    layout = openTab(layout, againstBranch);
    expect(shown(layout)).toEqual(againstBranch);
    layout = openBeside(layout, uncommitted, layout.root.id);
    expect(shown(layout)).toEqual(uncommitted);

    const tabId = findTabByKey(layout.root, 'file:diff:a.ts')?.tab.id ?? '';
    layout = openTab(updateTabRef(layout, tabId, againstStaged), uncommitted);
    expect(shown(layout)).toEqual(againstStaged);
    expect(allGroups(layout.root).flatMap((g) => g.tabs).filter((t) => t.ref.kind === 'file')).toHaveLength(1);
  });

  it('focuses a ref that is already open instead of adding it twice', () => {
    let layout = openTab(defaultLayout('a'), task('t1'));
    const before = allGroups(layout.root).flatMap((g) => g.tabs).length;
    layout = openTab(layout, task('t1'));
    expect(allGroups(layout.root).flatMap((g) => g.tabs)).toHaveLength(before);
  });

  it('reuses the one preview slot and keeps a tab opened for good', () => {
    let layout = openTab(defaultLayout('a'), file('a.ts'), { preview: true });
    layout = openTab(layout, file('b.ts'), { preview: true });
    expect(shape(layout.root)).toEqual(['chat:a', 'file:edit:b.ts']);
    layout = openTab(layout, file('b.ts'));
    layout = openTab(layout, file('c.ts'), { preview: true });
    expect(shape(layout.root)).toEqual(['chat:a', 'file:edit:b.ts', 'file:edit:c.ts']);
    const b = findTabByKey(layout.root, 'file:edit:b.ts');
    expect(b?.tab.preview).toBeUndefined();
  });

  it('keys a file by path and mode', () => {
    expect(tabKey(file('x.ts', 'edit'))).not.toBe(tabKey(file('x.ts', 'diff')));
  });
});

describe('closeTab', () => {
  it('activates the right neighbour, else the left', () => {
    let layout = defaultLayout('a');
    layout = openTab(layout, task('t1'));
    layout = openTab(layout, task('t2'));
    layout = activateTab(layout, groupOf(layout, 'task:t1').tabs[1].id);
    layout = closeTab(layout, groupOf(layout, 'task:t1').tabs[1].id);
    let group = groupOf(layout, 'task:t2');
    expect(group.tabs.find((t) => t.id === group.activeTabId)?.ref).toEqual(task('t2'));
    layout = closeTab(layout, group.tabs[1].id);
    group = groupOf(layout, 'chat:a');
    expect(group.activeTabId).toBe(group.tabs[0].id);
  });

  it("drops a side group with its last tab and focuses the chat it sat beside", () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    const side = groupOf(layout, 'task:t1');
    layout = closeTab(layout, side.tabs[0].id);
    expect(shape(layout.root)).toEqual(['chat:a']);
    expect(layout.focusedGroupId).toBe(layout.root.id);
  });

  it('keeps an empty group when the last tab of the last group closes', () => {
    const layout = defaultLayout('a');
    const next = closeTab(layout, rootGroup(layout).tabs[0].id);
    expect(rootGroup(next).tabs).toEqual([]);
  });
});

describe('normalizeRoot', () => {
  it('lifts a split with one child and flattens same-direction nesting', () => {
    const g = (id: string, key: string): Group => ({
      type: 'group',
      id,
      tabs: [{ id: `t${id}`, ref: task(key) }],
      activeTabId: `t${id}`,
    });
    const root: LayoutNode = {
      type: 'split',
      id: 's1',
      direction: 'row',
      sizes: [0.5, 0.5],
      children: [
        g('a', 'a'),
        {
          type: 'split',
          id: 's2',
          direction: 'row',
          sizes: [0.5, 0.5],
          children: [g('b', 'b'), { type: 'split', id: 's3', direction: 'column', sizes: [1], children: [g('c', 'c')] }],
        },
      ],
    };
    const next = normalizeRoot(root);
    expect(shape(next)).toEqual({ row: [['task:a'], ['task:b'], ['task:c']] });
    expect(next.type === 'split' && next.sizes).toEqual([0.5, 0.25, 0.25]);
  });

  it('resets unusable sizes to equal shares', () => {
    const g = (id: string): Group => ({ type: 'group', id, tabs: [{ id: `t${id}`, ref: task(id) }], activeTabId: `t${id}` });
    const next = normalizeRoot({ type: 'split', id: 's', direction: 'column', sizes: [0, Number.NaN], children: [g('a'), g('b')] });
    expect(next.type === 'split' && next.sizes).toEqual([0.5, 0.5]);
  });

  it('keeps an empty side placeholder but drops other empty groups', () => {
    const root: LayoutNode = {
      type: 'split',
      id: 's',
      direction: 'row',
      sizes: [0.4, 0.3, 0.3],
      children: [
        { type: 'group', id: 'a', tabs: [{ id: 't', ref: chat('a') }], activeTabId: 't' },
        { type: 'group', id: 'b', tabs: [], activeTabId: null },
        { type: 'group', id: 'c', tabs: [], activeTabId: null, side: true },
      ],
    };
    expect(shape(normalizeRoot(root))).toEqual({ row: [['chat:a'], []] });
  });
});

describe('openBeside', () => {
  it('splits the chat group to the right the first time', () => {
    const base = defaultLayout('a');
    const layout = openBeside(base, task('t1'), base.root.id);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['task:t1']] });
    expect(layout.root.type === 'split' && layout.root.sizes[1]).toBeCloseTo(0.42);
    expect(layout.focusedGroupId).toBe(groupOf(layout, 'task:t1').id);
  });

  it('then opens into the side group already there', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = openBeside(layout, file('x.ts'), chatGroupId(layout));
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['task:t1', 'file:edit:x.ts']] });
  });

  it('prefers the side group right of the source over one elsewhere', () => {
    const base = defaultLayout('a');
    // chat | task, then a diff group below the chat.
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = splitWith(layout, chatGroupId(layout), 'bottom', { kind: 'changes' }).layout;
    layout = openBeside(layout, file('y.ts'), chatGroupId(layout));
    expect(groupOf(layout, 'file:edit:y.ts').id).toBe(groupOf(layout, 'task:t1').id);
  });

  it('shows a tab that is already open and brings back a hidden side panel', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = toggleSide(layout);
    expect(layout.sideHidden).toBe(true);
    layout = openBeside(layout, task('t1'), chatGroupId(layout));
    expect(layout.sideHidden).toBe(false);
    expect(allGroups(layout.root)).toHaveLength(2);
  });

  it('reuses the remembered side size', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = resizeSplit(layout, layout.root.id, [0.7, 0.3]);
    expect(layout.sideSize).toBeCloseTo(0.3);
    layout = closeTab(layout, groupOf(layout, 'task:t1').tabs[0].id);
    layout = openBeside(layout, task('t2'), chatGroupId(layout));
    expect(layout.root.type === 'split' && layout.root.sizes[1]).toBeCloseTo(0.3);
  });

  it('opens in the group on the right even when it holds a chat', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, chat('b'), base.root.id);
    layout = openBeside(layout, file('x.ts'), base.root.id);
    layout = openBeside(layout, session('c'), base.root.id);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['chat:b', 'file:edit:x.ts', 'session:c']] });
  });

  it('opens a link from the right-hand chat in that chat\'s group', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, chat('b'), base.root.id);
    layout = openBeside(layout, task('t1'), groupOf(layout, 'chat:b').id);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['chat:b', 'task:t1']] });
  });

  it('opens a session in the side panel already there', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = openBeside(layout, session('b'), chatGroupId(layout));
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['task:t1', 'session:b']] });
    expect(isSideGroup(groupOf(layout, 'session:b'))).toBe(true);
    expect(focusedChatId(layout)).toBe('a');
  });

  it('keeps a link clicked in the side panel in that same group', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, session('b'), base.root.id);
    layout = openBeside(layout, session('c'), groupOf(layout, 'session:b').id);
    layout = openBeside(layout, file('x.ts'), groupOf(layout, 'session:c').id);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['session:b', 'session:c', 'file:edit:x.ts']] });
  });

  it('shows one preview at a time in the list it came from, until one is kept', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, { kind: 'history' }, base.root.id);
    const side = groupOf(layout, 'history').id;
    layout = openTab(layout, session('b'), { groupId: side, preview: true });
    layout = openTab(layout, localSession('n1'), { groupId: side, preview: true });
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['history', 'local-session:m1:claude:n1']] });
    layout = pinTab(layout, groupOf(layout, 'local-session:m1:claude:n1').tabs[1].id);
    layout = openTab(layout, session('a'), { groupId: side, preview: true });
    layout = openTab(layout, session('c'), { groupId: side, preview: true });
    expect(shape(layout.root)).toEqual({
      row: [['chat:a'], ['history', 'local-session:m1:claude:n1', 'session:c']],
    });
    expect(isSideGroup(groupOf(layout, 'history'))).toBe(true);
  });

  it('shows a session that is open as a chat where it is', () => {
    const base = ensureChat(defaultLayout('a'), 'b');
    const layout = openBeside(base, session('b'), chatGroupId(base));
    expect(shape(layout.root)).toEqual(['chat:a', 'chat:b']);
  });

  it('opens a chat as a second chat group beside the source', () => {
    const base = defaultLayout('a');
    const layout = openBeside(base, chat('b'), base.root.id);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['chat:b']] });
    expect(allGroups(layout.root).every((g) => !isSideGroup(g))).toBe(true);
  });
});

describe('openInGroup (the + menu)', () => {
  it('opens in the chat group it was asked from, even with a side group open', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = openInGroup(layout, { kind: 'files' }, chatGroupId(layout));
    expect(shape(layout.root)).toEqual({ row: [['chat:a', 'files'], ['task:t1']] });
    expect(layout.focusedGroupId).toBe(chatGroupId(layout));
  });

  it('opens in a side group it was asked from', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = openInGroup(layout, { kind: 'tasks' }, groupOf(layout, 'task:t1').id);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['task:t1', 'tasks']] });
  });

  it('moves a tab already open in another group here, after the active tab', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = openBeside(layout, { kind: 'changes' }, chatGroupId(layout));
    layout = openInGroup(layout, { kind: 'changes' }, chatGroupId(layout));
    expect(shape(layout.root)).toEqual({ row: [['chat:a', 'changes'], ['task:t1']] });
    expect(activeTabKey(layout, chatGroupId(layout))).toBe('changes');
  });

  it('shows one already in this group without adding another', () => {
    const base = defaultLayout('a');
    let layout = openInGroup(base, { kind: 'files' }, base.root.id);
    layout = activateTab(layout, groupOf(layout, 'chat:a').tabs[0].id);
    layout = openInGroup(layout, { kind: 'files' }, chatGroupId(layout));
    expect(shape(layout.root)).toEqual(['chat:a', 'files']);
    expect(activeTabKey(layout, chatGroupId(layout))).toBe('files');
  });

  it('closes the side group a moved tab leaves empty', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, { kind: 'files' }, base.root.id);
    layout = openInGroup(layout, { kind: 'files' }, chatGroupId(layout));
    expect(shape(layout.root)).toEqual(['chat:a', 'files']);
  });
});

describe('toggleSide', () => {
  it('opens an empty side group when there is nothing to show', () => {
    const layout = toggleSide(defaultLayout('a'));
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], []] });
    expect(sideVisible(layout)).toBe(true);
  });

  it('hides and shows the side groups without losing their tabs', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = toggleSide(layout);
    expect(shape(visibleRoot(layout))).toEqual(['chat:a']);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['task:t1']] });
    expect(layout.focusedGroupId).toBe(chatGroupId(layout));
    layout = toggleSide(layout);
    expect(shape(visibleRoot(layout))).toEqual({ row: [['chat:a'], ['task:t1']] });
  });

  it('a placeholder takes the first tab opened beside', () => {
    let layout = toggleSide(defaultLayout('a'));
    layout = openBeside(layout, { kind: 'files' }, chatGroupId(layout));
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['files']] });
    expect(groupOf(layout, 'files').side).toBeUndefined();
  });

  it('begins on the tab it is given, and only when nothing is there yet', () => {
    const agent: TabRef = { kind: 'agent', agentProfileId: 'p1' };
    let layout = toggleSide(defaultLayout('a'), agent);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['agent:p1']] });
    expect(sideVisible(layout)).toBe(true);
    layout = openBeside(layout, { kind: 'files' }, chatGroupId(layout));
    layout = closeTab(layout, groupOf(layout, 'agent:p1').tabs[0].id);
    layout = toggleSide(toggleSide(layout, agent), agent);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['files']] });
  });
});

describe('the tab of an agent', () => {
  it('is one per agent, and shows what it was last opened on', () => {
    const base = defaultLayout('a');
    const agent = (view?: 'instructions' | 'memory'): TabRef => ({
      kind: 'agent',
      agentProfileId: 'p1',
      ...(view ? { view } : {}),
    });
    let layout = openBeside(base, agent(), base.root.id);
    layout = openBeside(layout, agent('memory'), chatGroupId(layout));
    expect(groupOf(layout, 'agent:p1').tabs.map(({ ref }) => ref)).toEqual([agent('memory')]);
    layout = openBeside(layout, agent(), chatGroupId(layout));
    expect(groupOf(layout, 'agent:p1').tabs.map(({ ref }) => ref)).toEqual([agent()]);
  });
});

describe('moving and splitting tabs', () => {
  it('moves a tab into another group and drops the emptied one', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = moveTab(layout, groupOf(layout, 'task:t1').tabs[0].id, chatGroupId(layout), 0);
    expect(shape(layout.root)).toEqual(['task:t1', 'chat:a']);
  });

  it('splits a group with one of its tabs, nesting across directions', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = openBeside(layout, task('t2'), chatGroupId(layout));
    layout = splitWithTab(layout, groupOf(layout, 'task:t2').tabs[1].id, groupOf(layout, 'task:t1').id, 'bottom');
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], { column: [['task:t1'], ['task:t2']] }] });
  });

  it('will not split a group with its only tab', () => {
    const base = defaultLayout('a');
    const next = splitWithTab(base, rootGroup(base).tabs[0].id, base.root.id, 'right');
    expect(next).toBe(base);
  });

  it('flips a file between edit and diff in place, closing a duplicate', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, file('x.ts', 'diff'), base.root.id);
    layout = openBeside(layout, file('x.ts', 'edit'), chatGroupId(layout));
    const edit = groupOf(layout, 'file:edit:x.ts').tabs.find((t) => tabKey(t.ref) === 'file:edit:x.ts');
    layout = updateTabRef(layout, edit?.id ?? '', file('x.ts', 'diff'));
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['file:diff:x.ts']] });
  });

  it("takes a task tab back to the Tasks list in place, closing the list's old tab", () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, { kind: 'tasks' }, base.root.id);
    const side = groupOf(layout, 'tasks').id;
    layout = openTab(layout, task('t1'), { groupId: side });
    layout = openTab(layout, task('t2'), { groupId: side });
    const t1 = groupOf(layout, 'task:t1').tabs.find((t) => tabKey(t.ref) === 'task:t1');
    layout = activateTab(layout, t1?.id ?? '');
    layout = updateTabRef(layout, t1?.id ?? '', { kind: 'tasks' });
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['tasks', 'task:t2']] });
    expect(groupOf(layout, 'tasks').activeTabId).toBe(t1?.id);
  });
});

describe('takeChatPlace', () => {
  it('puts a chat where the one it replaces was, and leaves the one in view', () => {
    const base = ensureChat(ensureChat(defaultLayout('a'), 'b'), 'c');
    const layout = takeChatPlace(base, 'b', 'd');
    expect(shape(layout.root)).toEqual(['chat:a', 'chat:d', 'chat:c']);
    expect(focusedChatId(layout)).toBe('c');
    expect(focusedChatId(takeChatPlace(layout, 'c', 'e'))).toBe('e');
  });

  it('changes nothing when that one is not open', () => {
    const base = defaultLayout('a');
    expect(takeChatPlace(base, 'b', 'd')).toBe(base);
  });
});

describe('ensureChat', () => {
  it('adds a tab in the chat group', () => {
    const layout = ensureChat(defaultLayout('a'), 'b');
    expect(shape(layout.root)).toEqual(['chat:a', 'chat:b']);
  });

  it('adds to the focused chat group when there are two', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, chat('b'), base.root.id);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['chat:b']] });
    layout = ensureChat(layout, 'c');
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['chat:b', 'chat:c']] });
  });

  it('takes a session out of the side panel when it opens as a chat', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = openBeside(layout, session('b'), chatGroupId(layout));
    layout = ensureChat(layout, 'b');
    expect(shape(layout.root)).toEqual({ row: [['chat:a', 'chat:b'], ['task:t1']] });
  });

  it('focuses a chat that is already open', () => {
    let layout = ensureChat(defaultLayout('a'), 'b');
    layout = ensureChat(layout, 'a');
    const group = groupOf(layout, 'chat:a');
    expect(group.tabs.find((t) => t.id === group.activeTabId)?.ref).toEqual(chat('a'));
  });

  it('opens in the place the last chat left', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = closeTab(layout, groupOf(layout, 'chat:a').tabs[0].id);
    expect(shape(layout.root)).toEqual({ row: [[], ['task:t1']] });
    layout = ensureChat(layout, 'b');
    expect(shape(layout.root)).toEqual({ row: [['chat:b'], ['task:t1']] });
    expect(allGroups(layout.root).some((g) => g.main)).toBe(false);
  });

  it('gives a chat its own group when only side groups are left', () => {
    const layout: WorkspaceLayout = {
      ...defaultLayout(),
      root: { type: 'group', id: 'g1', tabs: [{ id: 't1', ref: task('t1') }], activeTabId: 't1' },
      focusedGroupId: 'g1',
    };
    expect(shape(ensureChat(layout, 'b').root)).toEqual({ row: [['chat:b'], ['task:t1']] });
  });
});

describe('closing chats', () => {
  it('keeps the place of the last chat, outside the side panel', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = closeTab(layout, groupOf(layout, 'chat:a').tabs[0].id);
    const [place, side] = allGroups(layout.root);
    expect(place.main).toBe(true);
    expect(isSideGroup(place)).toBe(false);
    expect(isSideGroup(side)).toBe(true);
    // Hiding the side panel still leaves the place on screen.
    expect(shape(visibleRoot(toggleSide(layout)))).toEqual([]);
  });

  it('opens a place on the left when the last chat shared its group', () => {
    let layout = openTab(defaultLayout('a'), task('t1'));
    layout = closeTab(layout, groupOf(layout, 'chat:a').tabs[0].id);
    expect(shape(layout.root)).toEqual({ row: [[], ['task:t1']] });
    const place = allGroups(layout.root)[0];
    expect(place.main).toBe(true);
    expect(layout.focusedGroupId).toBe(place.id);
  });

  it('closes a chat that is not the last one like any tab', () => {
    let layout = ensureChat(defaultLayout('a'), 'b');
    layout = closeTab(layout, groupOf(layout, 'chat:b').tabs[1].id);
    expect(shape(layout.root)).toEqual(['chat:a']);
    expect(allGroups(layout.root).some((g) => g.main)).toBe(false);
  });
});

describe('new chats', () => {
  const kinds = (group: Group) => group.tabs.map((t) => t.ref.kind);

  it('opens a new chat as a tab in the chat group "+" was pressed in', () => {
    const base = defaultLayout('a');
    const layout = openNewChat(base, base.root.id);
    const group = rootGroup(layout);
    expect(kinds(group)).toEqual(['chat', 'new-chat']);
    expect(group.tabs.find((t) => t.id === group.activeTabId)?.ref.kind).toBe('new-chat');
  });

  it('opens it where chats go when asked from the side panel (Start session on a task)', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    const side = groupOf(layout, 'task:t1');
    layout = openNewChat(layout, side.id);
    expect(kinds(groupOf(layout, 'chat:a'))).toEqual(['chat', 'new-chat']);
    expect(kinds(groupOf(layout, 'task:t1'))).toEqual(['task']);
  });

  it('opens in the side panel itself from its + or Chat tile', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    const side = groupOf(layout, 'task:t1');
    layout = openNewChat(layout, side.id, { here: true });
    expect(kinds(groupOf(layout, 'task:t1'))).toEqual(['task', 'new-chat']);
    expect(kinds(groupOf(layout, 'chat:a'))).toEqual(['chat']);
    expect(isSideGroup(groupOf(layout, 'task:t1'))).toBe(false);
  });

  it('opens in an empty side panel from its Chat tile', () => {
    let layout = toggleSide(defaultLayout('a'));
    const side = allGroups(layout.root).find((g) => g.tabs.length === 0);
    if (!side) throw new Error('expected an empty side group');
    layout = openNewChat(layout, side.id, { here: true });
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], [expect.stringMatching(/^new-chat:/)]] });
    expect(layout.sideHidden).toBeFalsy();
  });

  it('takes the place the last chat left, and keeps the group a chat group', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = closeTab(layout, groupOf(layout, 'chat:a').tabs[0].id);
    const place = allGroups(layout.root)[0];
    layout = openNewChat(layout, place.id);
    const [chats, side] = allGroups(layout.root);
    expect(kinds(chats)).toEqual(['new-chat']);
    expect(isSideGroup(chats)).toBe(false);
    expect(isSideGroup(side)).toBe(true);
  });

  it('counts as the last chat: closing it keeps the place', () => {
    const base = defaultLayout();
    let layout = openNewChat(base, base.root.id);
    layout = closeTab(layout, rootGroup(layout).tabs[0].id);
    expect(rootGroup(layout).main).toBe(true);
  });

  it('shows a blank new chat again instead of opening another', () => {
    const written = new Set<string>();
    const hasDraft = (draftId: string) => written.has(draftId);
    let layout = showNewChat(defaultLayout('a'), hasDraft);
    const first = rootGroup(layout).tabs[1];
    layout = showNewChat(ensureChat(layout, 'a'), hasDraft);
    expect(kinds(rootGroup(layout))).toEqual(['chat', 'new-chat']);
    expect(rootGroup(layout).activeTabId).toBe(first.id);

    if (first.ref.kind !== 'new-chat') throw new Error('expected a new chat');
    written.add(first.ref.draftId);
    layout = showNewChat(layout, hasDraft);
    expect(kinds(rootGroup(layout))).toEqual(['chat', 'new-chat', 'new-chat']);
    expect(rootGroup(layout).activeTabId).not.toBe(first.id);
  });

  it('leaves a new chat started from a task to that task', () => {
    const base = defaultLayout('a');
    const layout = showNewChat(openNewChat(base, base.root.id, { taskId: 't1' }), () => false);
    expect(kinds(rootGroup(layout))).toEqual(['chat', 'new-chat', 'new-chat']);
  });

  it('leaves a new chat in the side panel to the passage it was opened on', () => {
    const base = defaultLayout('a');
    const layout = showNewChat(
      openBeside(base, { kind: 'new-chat', draftId: 'd1', side: true }, base.root.id),
      () => false,
    );
    expect(kinds(groupOf(layout, 'chat:a'))).toEqual(['chat', 'new-chat']);
    expect(layout.focusedGroupId).toBe(groupOf(layout, 'chat:a').id);
  });

  it('comes out from behind a maximized side panel', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    layout = setMaximized(layout, groupOf(layout, 'task:t1').id);
    layout = showNewChat(layout, () => false);
    expect(layout.maximizedGroupId).toBeUndefined();
    expect(kinds(groupOf(layout, 'chat:a'))).toEqual(['chat', 'new-chat']);
  });

  it("becomes the session's chat in place once it starts", () => {
    const base = defaultLayout('a');
    let layout = openNewChat(base, base.root.id);
    const draft = rootGroup(layout).tabs[1];
    layout = startChat(layout, draft.id, 'b');
    expect(shape(layout.root)).toEqual(['chat:a', 'chat:b']);
    expect(rootGroup(layout).tabs[1].id).toBe(draft.id);
    expect(focusedChatId(layout)).toBe('b');
    // Only a new chat becomes one.
    expect(startChat(layout, draft.id, 'c')).toBe(layout);
  });
});

describe("a new chat beside an agent's own", () => {
  const drafts = (layout: WorkspaceLayout) =>
    allGroups(layout.root).map((g) => g.tabs.map((t) => t.ref.kind === 'new-chat' && t.ref.side === true));

  it('leaves the chat alone in the middle, wherever it was asked for', () => {
    const base = defaultLayout('a');
    let layout = openNewChat(base, base.root.id, { here: true, side: true });
    expect(drafts(layout)).toEqual([[false], [true]]);
    layout = openNewChat(layout, sideGroups(layout.root)[0].id, { here: true, side: true });
    expect(drafts(layout)).toEqual([[false], [true, true]]);
  });

  it('goes back to one with nothing in it', () => {
    const layout = showNewChat(defaultLayout('a'), () => false, { side: true });
    expect(drafts(showNewChat(layout, () => false, { side: true }))).toEqual([[false], [true]]);
    expect(drafts(showNewChat(layout, () => true, { side: true }))).toEqual([[false], [true, true]]);
  });
});

describe('a new chat in the side panel (Ask in new chat)', () => {
  const ask = (draftId: string): TabRef => ({ kind: 'new-chat', draftId, side: true, agent: 'claude' });

  it('opens a side panel, or a tab in the one already there', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, ask('d1'), base.root.id);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['new-chat:d1']] });
    expect(isSideGroup(groupOf(layout, 'new-chat:d1'))).toBe(true);
    layout = openBeside(layout, ask('d2'), chatGroupId(layout));
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['new-chat:d1', 'new-chat:d2']] });
  });

  it('is put away and brought back with the side panel', () => {
    const base = defaultLayout('a');
    let layout = toggleSide(openBeside(base, ask('d1'), base.root.id));
    expect(shape(visibleRoot(layout))).toEqual(['chat:a']);
    layout = toggleSide(layout);
    expect(shape(visibleRoot(layout))).toEqual({ row: [['chat:a'], ['new-chat:d1']] });
  });

  it('becomes the session shown there once it starts, the chat it came from still the one in use', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, ask('d1'), base.root.id);
    layout = startChat(layout, groupOf(layout, 'new-chat:d1').tabs[0].id, 'b');
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['session:b']] });
    expect(sideVisible(layout)).toBe(true);
    expect(focusedChatId(layout)).toBe('a');
  });
});

describe('maximize, prune, rects', () => {
  it('draws only the maximized group, and forgets it with the group', () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    const side = groupOf(layout, 'task:t1');
    layout = setMaximized(layout, side.id);
    expect(shape(visibleRoot(layout))).toEqual(['task:t1']);
    layout = closeTab(layout, side.tabs[0].id);
    expect(layout.maximizedGroupId).toBeUndefined();
  });

  it('prunes tabs a predicate rejects', () => {
    let layout = ensureChat(defaultLayout('a'), 'b');
    layout = pruneTabs(layout, (ref) => !(ref.kind === 'chat' && ref.instanceId === 'b'));
    expect(shape(layout.root)).toEqual(['chat:a']);
  });

  it('places groups in a unit square', () => {
    const base = defaultLayout('a');
    const layout = openBeside(base, task('t1'), base.root.id);
    const rects = groupRects(layout.root);
    const chatRect = rects.get(chatGroupId(layout));
    expect(chatRect?.x).toBe(0);
    expect(chatRect?.w).toBeCloseTo(0.58);
    expect(chatRect?.h).toBe(1);
    expect(rects.get(groupOf(layout, 'task:t1').id)?.x).toBeCloseTo(0.58);
  });

  it('fixLayout repairs a focus that points nowhere', () => {
    const layout = fixLayout({ ...defaultLayout('a'), focusedGroupId: 'gone' });
    expect(layout.focusedGroupId).toBe(layout.root.id);
  });
});

describe('focusedChatId', () => {
  it("names the focused group's chat, else the first chat shown", () => {
    const base = defaultLayout('a');
    let layout = openBeside(base, task('t1'), base.root.id);
    expect(focusedChatId(layout)).toBe('a');
    layout = ensureChat(layout, 'b');
    expect(focusedChatId(layout)).toBe('b');
    layout = activateTab(layout, groupOf(layout, 'task:t1').tabs[0].id);
    expect(focusedChatId(layout)).toBe('b');
  });

  it('is null with no chat open', () => {
    const base = defaultLayout('a');
    const layout = closeTab(base, rootGroup(base).tabs[0].id);
    expect(focusedChatId(layout)).toBeNull();
  });
});

describe('carrySidePanel (a new session takes the new-session panel along)', () => {
  const terminal: TabRef = { kind: 'terminal', terminalId: 'x' };
  /** The page's panel: `refs` in one side group, the last one in view. */
  function panelWith(...refs: TabRef[]): WorkspaceLayout {
    const group = emptyGroup({ side: true });
    let layout: WorkspaceLayout = { version: LAYOUT_VERSION, root: group, focusedGroupId: group.id, sideHidden: false };
    for (const ref of refs) layout = openTab(layout, ref);
    return layout;
  }
  const everything = () => true;

  it('brings the panel as it was into a workspace without a side panel', () => {
    let panel = panelWith({ kind: 'files' }, file('a.ts'));
    panel = splitWith(panel, panel.focusedGroupId, 'right', terminal).layout;
    const into = defaultLayout('a');
    const layout = carrySidePanel(into, panel, everything);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['files', 'file:edit:a.ts'], ['terminal:x']] });
    expect(layout.focusedGroupId).toBe(chatGroupId(layout));
    expect(activeTabKey(layout, groupOf(layout, 'files').id)).toBe('file:edit:a.ts');
    expect(sideVisible(layout)).toBe(true);
  });

  it('adds only what the workspace lacks to its side panel, on the tab in view', () => {
    let into = defaultLayout('a');
    into = openBeside(into, { kind: 'files' }, into.root.id);
    into = activateTab(into, groupOf(into, 'chat:a').tabs[0].id);
    const panel = panelWith({ kind: 'files' }, { kind: 'changes' }, task('t1'));
    const inView = groupOf(panel, 'changes').tabs[1].id;
    const layout = carrySidePanel(into, activateTab(panel, inView), everything);
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['files', 'changes', 'task:t1']] });
    expect(activeTabKey(layout, groupOf(layout, 'files').id)).toBe('changes');
    expect(layout.focusedGroupId).toBe(chatGroupId(layout));
  });

  it('leaves out what `keep` rejects, and shows a hidden side panel', () => {
    let into = defaultLayout('a');
    into = openBeside(into, task('t1'), into.root.id);
    into = toggleSide(into);
    expect(sideVisible(into)).toBe(false);
    const layout = carrySidePanel(into, panelWith({ kind: 'files' }, terminal), (ref) => ref.kind !== 'terminal');
    expect(shape(layout.root)).toEqual({ row: [['chat:a'], ['task:t1', 'files']] });
    expect(sideVisible(layout)).toBe(true);
  });

  it('changes nothing when there is nothing new to bring', () => {
    let into = defaultLayout('a');
    into = openBeside(into, { kind: 'files' }, into.root.id);
    expect(carrySidePanel(into, panelWith({ kind: 'files' }), everything)).toBe(into);
    expect(carrySidePanel(into, panelWith(), everything)).toBe(into);
  });
});
