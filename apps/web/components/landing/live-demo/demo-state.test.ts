import { describe, expect, it } from 'vitest';
import { DEMO_FILES, INITIAL_STATE, MESSAGE_LIST, QUOTED, SAY } from './demo-content';
import { branchFromPrompt, demoReducer, openQuestion, titleFromPrompt, worktreeOf, type DemoAction, type DemoState } from './demo-state';
import { runDemoCommand } from './demo-terminal';
import { countDiff } from './parts';
import { SCENES, sceneState } from './scenes';
import { treeRows } from './side-panel';

const session = (state: DemoState, id: string) => {
  const found = state.sessions.find((s) => s.id === id);
  if (!found) throw new Error(`no session ${id}`);
  return found;
};
const worktree = (state: DemoState, id: string) => worktreeOf(state, session(state, id));

const run = (state: DemoState, ...actions: DemoAction[]) => actions.reduce(demoReducer, state);
const ticks = (state: DemoState, n: number) => run(state, ...Array.from({ length: n }, () => ({ type: 'tick' }) as const));
const settled = ticks(INITIAL_STATE, 20);

describe('demoReducer', () => {
  it('plays a working session to the end, and its edits join the worktree', () => {
    const queued = session(INITIAL_STATE, 'quote').queue.length;
    const done = ticks(INITIAL_STATE, queued);
    expect(session(done, 'quote').status).toBe('idle');
    expect(worktree(done, 'quote').diffs).toHaveLength(3);
    expect(worktree(done, 'quote-review').diffs).toHaveLength(3);
  });

  it('says the same line counts in the chat as in Changes', () => {
    for (const { id, items } of ticks(INITIAL_STATE, 20).sessions) {
      for (const item of items) {
        if (item.kind !== 'tool' || item.plus === undefined) continue;
        const diff = worktree(settled, id).diffs.find((d) => d.path === item.detail);
        if (diff) expect([diff.path, item.plus, item.minus]).toEqual([diff.path, ...Object.values(countDiff(diff))]);
      }
    }
  });

  it('leaves a session unread unless it is the one on screen', () => {
    expect(session(settled, 'reconnect').status).toBe('unread');
    expect(session(run(settled, { type: 'open-session', id: 'reconnect' }), 'reconnect').status).toBe('idle');
  });

  it('returns the same state once nothing is working', () => {
    expect(demoReducer(settled, { type: 'tick' })).toBe(settled);
  });

  it('waits on a question until it is answered, and takes one answer', () => {
    expect(openQuestion(session(settled, 'freeze'))).not.toBeNull();
    const answered = demoReducer(settled, { type: 'answer', id: 'freeze', option: 1 });
    expect(session(answered, 'freeze').status).toBe('working');
    expect(openQuestion(session(answered, 'freeze'))).toBeNull();
    expect(demoReducer(answered, { type: 'answer', id: 'freeze', option: 0 }).sessions).toEqual(answered.sessions);
  });

  it('answers a message, and ignores an empty one', () => {
    const sent = demoReducer(INITIAL_STATE, { type: 'send', id: 'sync', text: ' Try it on Wi-Fi ' });
    expect(session(sent, 'sync').items.at(-1)).toEqual({ kind: 'user', text: 'Try it on Wi-Fi' });
    expect(session(ticks(sent, 2), 'sync').status).toBe('unread');
    expect(demoReducer(INITIAL_STATE, { type: 'send', id: 'sync', text: '  ' })).toBe(INITIAL_STATE);
  });

  it('moves a task to In Progress when a session starts on it, then to In Review', () => {
    const started = demoReducer(INITIAL_STATE, { type: 'start-task', id: 'HAB-27', agent: 'claude' });
    const task = started.tasks.find((t) => t.id === 'HAB-27');
    expect(task?.status).toBe('in_progress');
    expect(started.sessions[0].id).toBe(task?.sessionId);
    expect(worktree(started, started.sessions[0].id).project).toBe('habit-rewards');
    expect(demoReducer(started, { type: 'start-task', id: 'HAB-27', agent: 'codex' })).toBe(started);
    expect(ticks(started, 5).tasks.find((t) => t.id === 'HAB-27')?.status).toBe('in_review');
  });

  it('adds a task with a title of its own', () => {
    const added = demoReducer(INITIAL_STATE, { type: 'add-task', title: ' Try it ', status: 'todo' });
    expect(added.tasks[0]).toMatchObject({ title: 'Try it', status: 'todo', sessionId: null });
    expect(demoReducer(INITIAL_STATE, { type: 'add-task', title: ' ', status: 'todo' })).toBe(INITIAL_STATE);
  });

  it('runs an automation once at a time and marks the run finished', () => {
    const running = demoReducer(INITIAL_STATE, { type: 'run-automation', id: 'triage' });
    const runs = (s: DemoState) => s.automations.find((a) => a.id === 'triage')?.runs ?? [];
    expect(runs(running)[0].running).toBe(true);
    expect(demoReducer(running, { type: 'run-automation', id: 'triage' })).toBe(running);
    expect(runs(ticks(running, 5))[0].running).toBe(false);
  });
});

describe('quotes', () => {
  it('go out with the next message, or alone, and only from the open session', () => {
    const quoted = run(settled, { type: 'quote', quote: { text: QUOTED } });
    expect(session(run(quoted, { type: 'send', id: 'quote', text: 'Why?' }), 'quote').items.at(-1)).toEqual({
      kind: 'user', text: 'Why?', quote: { text: QUOTED },
    });
    const alone = run(quoted, { type: 'send', id: 'quote', text: '' });
    expect(session(alone, 'quote').status).toBe('working');
    expect(alone.quote).toBeNull();
    expect(run(quoted, { type: 'send', id: 'sync', text: '' })).toBe(quoted);
  });

  it('are dropped when another session opens', () => {
    const quoted = run(settled, { type: 'quote', quote: { text: QUOTED } });
    expect(run(quoted, { type: 'open-session', id: 'sync' }).quote).toBeNull();
  });

  it('with a comment make the agent change the file it is about', () => {
    const before = worktree(settled, 'quote').diffs.find((d) => d.path === MESSAGE_LIST);
    const fixed = ticks(run(settled, { type: 'quote', quote: { text: 'x', comment: SAY.comment } }, { type: 'send', id: 'quote', text: '' }), 5);
    const now = worktree(fixed, 'quote').diffs;
    expect(now).toHaveLength(3);
    expect(now.find((d) => d.path === MESSAGE_LIST)?.lines).not.toEqual(before?.lines);
  });
});

describe('git', () => {
  const commit = (state: DemoState) => run(state, { type: 'commit', worktree: 'quote-replies', message: ' Quote ' });

  it('commits what is staged, or everything when nothing is', () => {
    expect(worktree(commit(settled), 'quote')).toMatchObject({ diffs: [], commits: ['Quote'] });
    const staged = run(settled, { type: 'stage', worktree: 'quote-replies', path: MESSAGE_LIST });
    expect(worktree(commit(staged), 'quote').diffs).toHaveLength(2);
  });

  it('refuses an empty message or an empty change', () => {
    expect(run(settled, { type: 'commit', worktree: 'quote-replies', message: ' ' })).toBe(settled);
    const clean = commit(settled);
    expect(commit(clean)).toBe(clean);
  });

  it('shows the pull request on the worktree, open and then merged', () => {
    const opened = ticks(run(settled, { type: 'send', id: 'quote', text: SAY.openPr }), 5);
    expect(worktree(opened, 'quote').pr?.state).toBe('open');
    const merged = ticks(run(opened, { type: 'send', id: 'quote', text: SAY.merge }), 5);
    expect(worktree(merged, 'quote').pr?.state).toBe('merged');
  });
});

describe('side panel', () => {
  it('opens a tab once, and falls back to its neighbour when closed', () => {
    const open = run(settled, { type: 'open-tab', tab: 'terminal' }, { type: 'open-tab', tab: 'changes' }, { type: 'open-tab', tab: 'terminal' });
    expect(open.panel).toEqual({ open: true, tabs: ['changes', 'terminal'], active: 'terminal' });
    expect(run(open, { type: 'close-tab', tab: 'terminal' }).panel.active).toBe('changes');
    expect(run(open, { type: 'close-tab', tab: 'terminal' }, { type: 'close-tab', tab: 'changes' }).panel.active).toBeNull();
  });

  it('closes files of the project you leave', () => {
    const open = run(settled, { type: 'open-tab', tab: `file:${MESSAGE_LIST}` }, { type: 'open-session', id: 'freeze' });
    expect(open.panel).toEqual({ open: true, tabs: ['changes'], active: 'changes' });
  });

  it('lists folders before the files in them, and hides what is folded', () => {
    const paths = treeRows(DEMO_FILES['habit-rewards']).map((r) => r.path);
    expect(paths.slice(0, 3)).toEqual(['lib', 'lib/shop', 'lib/shop/shop_page.dart']);
    expect(paths.at(-1)).toBe('README.md');
    expect(treeRows(DEMO_FILES['habit-rewards'], new Set(['lib'])).map((r) => r.path)).toEqual(['lib', 'README.md']);
  });
});

describe('scenes', () => {
  it('do every step in time, in order, and end somewhere new', () => {
    for (const scene of SCENES) {
      const times = scene.steps.map((s) => s.at);
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(Math.max(...times)).toBeLessThan(scene.ms);
      expect(run(sceneState(scene), ...scene.steps.map((s) => s.action))).not.toEqual(sceneState(scene));
    }
  });

  it('start with the sessions they need already finished', () => {
    const quote = SCENES.find((s) => s.id === 'quote');
    expect(quote && session(sceneState(quote), 'quote').queue).toEqual([]);
  });
});

describe('phone notification', () => {
  const until = session(INITIAL_STATE, 'quote').queue.length;

  it('says who stopped, unless the phone is already on that chat', () => {
    expect(ticks(INITIAL_STATE, until).notice).toEqual({ sessionId: 'quote', reason: 'done' });
    expect(ticks(run(INITIAL_STATE, { type: 'open-session', id: 'quote' }), until).notice).toBeNull();
  });

  it('goes away when its session is opened', () => {
    expect(run(ticks(INITIAL_STATE, until), { type: 'open-session', id: 'quote' }).notice).toBeNull();
  });
});

describe('names made from a prompt', () => {
  it('cuts a long first line and drops the rest', () => {
    expect(titleFromPrompt('Short one\nmore')).toBe('Short one');
    expect(titleFromPrompt('a'.repeat(80))).toHaveLength(42);
  });

  it('makes a branch from the first three words', () => {
    expect(branchFromPrompt('Add dark mode to settings')).toBe('add-dark-mode');
    expect(branchFromPrompt('加一个深色模式')).toBe('new-session');
  });
});

describe('runDemoCommand', () => {
  const answer = (input: string) => runDemoCommand(input, worktree(settled, 'quote'), settled);

  it('answers known commands, clears, and says so when it does not know one', () => {
    expect(answer('git  branch')).toEqual(['* quote-replies', '  main']);
    expect(answer('git status')).toHaveLength(4);
    expect(answer('clear')).toBe('clear');
    expect(answer('sudo rm')[0]).toContain('"sudo"');
  });
});
