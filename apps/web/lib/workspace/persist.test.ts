import { describe, expect, it } from 'vitest';
import { closeTab, defaultLayout, openBeside, openNewChat, setMaximized, tabKey, allGroups, type WorkspaceLayout } from './layout';
import { layoutStorageKey, loadLayout, parseLayout, saveLayout, serializeLayout } from './persist';
import { workspaceFor, workspaceOfRow } from './workspace-key';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

function sample(): WorkspaceLayout {
  const base = defaultLayout('a');
  return openBeside(base, { kind: 'file', path: 'src/x.ts', mode: 'diff', baseRef: 'index' }, base.root.id);
}

describe('layout persistence', () => {
  it('round-trips a layout under a per-workspace key', () => {
    const storage = memoryStorage();
    const layout = sample();
    saveLayout(storage, 'm1:/code/app', layout);
    expect(storage.getItem(layoutStorageKey('m1:/code/app'))).not.toBeNull();
    expect(loadLayout(storage, 'm1:/code/app')).toEqual(layout);
    expect(loadLayout(storage, 'm1:/code/other')).toBeNull();
  });

  it('keeps which branch and repository a diff was opened against', () => {
    const storage = memoryStorage();
    const base = defaultLayout('a');
    const layout = openBeside(
      base,
      {
        kind: 'file',
        path: 'web/src/new.ts',
        mode: 'diff',
        repo: 'web',
        baseRef: { commit: 'abc1234', branch: 'origin/main', path: 'src/old.ts' },
      },
      base.root.id,
    );
    saveLayout(storage, 'm1:/code/app', layout);
    expect(loadLayout(storage, 'm1:/code/app')).toEqual(layout);
  });

  it('keeps the place of a closed last chat', () => {
    const storage = memoryStorage();
    const layout = sample();
    const chatTab = allGroups(layout.root).flatMap((g) => g.tabs).find((t) => t.ref.kind === 'chat');
    const closed = closeTab(layout, chatTab?.id ?? '');
    saveLayout(storage, 'm1:/code/app', closed);
    const loaded = loadLayout(storage, 'm1:/code/app');
    expect(loaded).toEqual(closed);
    expect(loaded && allGroups(loaded.root)[0].main).toBe(true);
  });

  it('keeps a new chat (with its task) and the task board', () => {
    const storage = memoryStorage();
    const base = defaultLayout('a');
    let layout = openNewChat(base, base.root.id, { taskId: 'task-1', subtaskIds: ['task-2'] });
    layout = openBeside(layout, { kind: 'tasks' }, layout.focusedGroupId);
    saveLayout(storage, 'm1:/code/app', layout);
    const loaded = loadLayout(storage, 'm1:/code/app');
    expect(loaded).toEqual(layout);
    const refs = loaded ? allGroups(loaded.root).flatMap((g) => g.tabs.map((t) => t.ref)) : [];
    expect(refs.find((r) => r.kind === 'new-chat')).toMatchObject({ taskId: 'task-1', subtaskIds: ['task-2'] });
    expect(refs.some((r) => r.kind === 'tasks')).toBe(true);
  });

  it('keeps a new chat in the side panel there, with its agent', () => {
    const storage = memoryStorage();
    const base = defaultLayout('a');
    const layout = openBeside(base, { kind: 'new-chat', draftId: 'd1', side: true, agent: 'codex' }, base.root.id);
    saveLayout(storage, 'm1:/code/app', layout);
    expect(loadLayout(storage, 'm1:/code/app')).toEqual(layout);
  });

  it('keeps browser tabs, two of them side by side', () => {
    const storage = memoryStorage();
    const base = defaultLayout('a');
    let layout = openBeside(base, { kind: 'browser', browserId: 'b1' }, base.root.id);
    layout = openBeside(layout, { kind: 'browser', browserId: 'b2' }, base.root.id);
    saveLayout(storage, 'm1:/code/app', layout);
    const loaded = loadLayout(storage, 'm1:/code/app');
    expect(loaded).toEqual(layout);
    const keys = loaded ? allGroups(loaded.root).flatMap((g) => g.tabs.map((t) => tabKey(t.ref))) : [];
    expect(keys).toEqual(['chat:a', 'browser:b1', 'browser:b2']);
  });

  it("keeps an agent's tab open, on the document it showed", () => {
    const storage = memoryStorage();
    const base = defaultLayout('a');
    const layout = openBeside(base, { kind: 'agent', agentProfileId: 'scout', view: 'memory' }, base.root.id);
    saveLayout(storage, 'm1:~/vicoa/agents/scout', layout);
    expect(loadLayout(storage, 'm1:~/vicoa/agents/scout')).toEqual(layout);
  });

  it('keeps History and a session opened from it before its import', () => {
    const storage = memoryStorage();
    const base = defaultLayout('a');
    let layout = openBeside(base, { kind: 'history' }, base.root.id);
    layout = openBeside(
      layout,
      {
        kind: 'local-session',
        machineId: 'm1',
        agent: 'claude',
        nativeId: 'n1',
        title: 'Fix the cart',
        projectDir: '/work/storefront',
      },
      base.root.id,
      { preview: true },
    );
    saveLayout(storage, 'm1:/code/app', layout);
    expect(loadLayout(storage, 'm1:/code/app')).toEqual(layout);
  });

  it('does not keep the maximized group', () => {
    const layout = sample();
    const maxed = setMaximized(layout, layout.root.type === 'split' ? layout.focusedGroupId : layout.root.id);
    expect(parseLayout(serializeLayout(maxed))?.maximizedGroupId).toBeUndefined();
  });

  it('rejects garbage, an unknown version and duplicate ids', () => {
    expect(parseLayout('not json')).toBeNull();
    expect(parseLayout(JSON.stringify({ hello: 1 }))).toBeNull();
    expect(parseLayout(JSON.stringify({ ...sample(), version: 2 }))).toBeNull();
    const dup = defaultLayout('a');
    const root = dup.root.type === 'group' ? dup.root : null;
    const twice = JSON.stringify({ ...dup, root: { ...root, tabs: [...(root?.tabs ?? []), ...(root?.tabs ?? [])] } });
    expect(parseLayout(twice)).toBeNull();
  });

  it('drops a tab of a kind it does not know and keeps the rest', () => {
    const layout = sample();
    const json = JSON.parse(serializeLayout(layout));
    json.root.children[1].tabs.push({ id: 't-new', ref: { kind: 'whiteboard', board: 'b1' } });
    const parsed = parseLayout(JSON.stringify(json));
    expect(parsed).not.toBeNull();
    const keys = allGroups(parsed?.root ?? layout.root).flatMap((g) => g.tabs.map((t) => tabKey(t.ref)));
    expect(keys).toEqual(['chat:a', 'file:diff:src/x.ts']);
  });

  it('repairs what it can: a group emptied by dropped tabs goes away', () => {
    const layout = sample();
    const json = JSON.parse(serializeLayout(layout));
    json.root.children[1].tabs = [{ id: 't-new', ref: { kind: 'whiteboard' } }];
    const parsed = parseLayout(JSON.stringify(json));
    expect(parsed?.root.type).toBe('group');
  });
});

describe('workspaceFor', () => {
  it('keys a session by machine and canonical folder', () => {
    const a = workspaceFor({ instanceId: 's1', machineId: 'm1', cwd: '~/code/app/', homeDir: '/Users/ada', isOwner: true });
    const b = workspaceFor({ instanceId: 's2', machineId: 'm1', cwd: '/Users/ada/code/app', homeDir: '/Users/ada', isOwner: undefined });
    expect(a.key).toBe('m1:/Users/ada/code/app');
    expect(b.key).toBe(a.key);
    expect(a.hasFolder).toBe(true);
  });

  it('gives a session without a machine, a folder or ownership a chat-only workspace', () => {
    expect(workspaceFor({ instanceId: 's1', machineId: null, cwd: '/x', homeDir: null, isOwner: true }).key).toBe('session:s1');
    expect(workspaceFor({ instanceId: 's1', machineId: 'm1', cwd: '  ', homeDir: null, isOwner: true }).key).toBe('session:s1');
    const shared = workspaceFor({ instanceId: 's1', machineId: 'm1', cwd: '/x', homeDir: null, isOwner: false });
    expect(shared.key).toBe('session:s1');
    expect(shared.hasFolder).toBe(false);
  });
});

describe('workspaceOfRow', () => {
  const row = { id: 's1', machine_id: 'm1', project: '~/code/app', home_dir: '/Users/ada' };
  it('keys an owned session by machine and folder', () => {
    expect(workspaceOfRow(row).key).toBe('m1:/Users/ada/code/app');
    expect(workspaceOfRow({ ...row, is_owner: true }).key).toBe('m1:/Users/ada/code/app');
  });
  it("gives someone else's session a chat-only workspace", () => {
    expect(workspaceOfRow({ ...row, owner: { id: 'u2' } }).key).toBe('session:s1');
    expect(workspaceOfRow({ ...row, is_owner: false }).key).toBe('session:s1');
  });
});
