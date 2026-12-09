import { describe, expect, it } from 'vitest';
import { applyDrop, bodyZone } from './drop';
import { allGroups, defaultLayout, openBeside, openTab, tabKey, type Group, type LayoutNode, type TabRef, type WorkspaceLayout } from './layout';

const task = (taskId: string): TabRef => ({ kind: 'task', taskId });

function shape(node: LayoutNode): unknown {
  if (node.type === 'group') return node.tabs.map((t) => tabKey(t.ref));
  return { [node.direction]: node.children.map(shape) };
}

function groupOf(layout: WorkspaceLayout, key: string): Group {
  const group = allGroups(layout.root).find((g) => g.tabs.some((t) => tabKey(t.ref) === key));
  if (!group) throw new Error(`no group holds ${key}`);
  return group;
}

function tabIdOf(layout: WorkspaceLayout, key: string): string {
  const tab = groupOf(layout, key).tabs.find((t) => tabKey(t.ref) === key);
  if (!tab) throw new Error(`no tab ${key}`);
  return tab.id;
}

/** Chat a, and a side group holding tasks t1 and t2. */
function sample(): WorkspaceLayout {
  const base = defaultLayout('a');
  const layout = openBeside(base, task('t1'), base.root.id);
  return openTab(layout, task('t2'), { groupId: groupOf(layout, 'task:t1').id });
}

describe('bodyZone', () => {
  const rect = { left: 100, top: 100, width: 400, height: 200 };
  it('splits near an edge', () => {
    expect(bodyZone(rect, { x: 110, y: 200 })).toEqual({ kind: 'edge', edge: 'left' });
    expect(bodyZone(rect, { x: 490, y: 200 })).toEqual({ kind: 'edge', edge: 'right' });
    expect(bodyZone(rect, { x: 300, y: 105 })).toEqual({ kind: 'edge', edge: 'top' });
    expect(bodyZone(rect, { x: 300, y: 295 })).toEqual({ kind: 'edge', edge: 'bottom' });
  });
  it('moves in from the middle', () => {
    expect(bodyZone(rect, { x: 300, y: 200 })).toEqual({ kind: 'center' });
  });
  it('takes the nearest edge in a corner', () => {
    expect(bodyZone(rect, { x: 105, y: 140 })).toEqual({ kind: 'edge', edge: 'left' });
  });
});

describe('applyDrop', () => {
  it('reorders within a strip', () => {
    const layout = sample();
    const side = groupOf(layout, 'task:t1');
    const next = applyDrop(layout, tabIdOf(layout, 'task:t2'), { groupId: side.id, zone: { kind: 'strip', index: 0 } });
    expect(shape(next.root)).toEqual({ row: [['chat:a'], ['task:t2', 'task:t1']] });
  });

  it('moves a tab into another group through its strip or middle', () => {
    const layout = sample();
    const chatGroup = groupOf(layout, 'chat:a');
    const viaStrip = applyDrop(layout, tabIdOf(layout, 'task:t2'), { groupId: chatGroup.id, zone: { kind: 'strip', index: 1 } });
    expect(shape(viaStrip.root)).toEqual({ row: [['chat:a', 'task:t2'], ['task:t1']] });
    const viaMiddle = applyDrop(layout, tabIdOf(layout, 'task:t2'), { groupId: chatGroup.id, zone: { kind: 'center' } });
    expect(shape(viaMiddle.root)).toEqual(shape(viaStrip.root));
  });

  it('splits a group at an edge, nesting a column inside the row', () => {
    const layout = sample();
    const side = groupOf(layout, 'task:t1');
    const next = applyDrop(layout, tabIdOf(layout, 'task:t2'), { groupId: side.id, zone: { kind: 'edge', edge: 'bottom' } });
    expect(shape(next.root)).toEqual({ row: [['chat:a'], { column: [['task:t1'], ['task:t2']] }] });
  });

  it('leaves the layout alone for a drop that changes nothing', () => {
    const layout = sample();
    const side = groupOf(layout, 'task:t1');
    expect(applyDrop(layout, tabIdOf(layout, 'task:t1'), { groupId: side.id, zone: { kind: 'center' } })).toBe(layout);
    const lone = defaultLayout('a');
    expect(
      applyDrop(lone, tabIdOf(lone, 'chat:a'), { groupId: lone.root.id, zone: { kind: 'edge', edge: 'right' } }),
    ).toBe(lone);
  });

  it('drops a group emptied by the move', () => {
    const base = defaultLayout('a');
    const layout = openBeside(base, task('t1'), base.root.id);
    const next = applyDrop(layout, tabIdOf(layout, 'task:t1'), {
      groupId: groupOf(layout, 'chat:a').id,
      zone: { kind: 'edge', edge: 'bottom' },
    });
    expect(shape(next.root)).toEqual({ column: [['chat:a'], ['task:t1']] });
  });
});
