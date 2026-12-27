import { describe, expect, it } from 'vitest';
import { COMMENT_LINE, DEMO_FILES, fileLines, INITIAL_STATE, MESSAGE_LIST, QUOTED, SAY } from './demo-content';
import {
  agoLabel, branchFromPrompt, demoReducer, noticeText, openQuestion, titleFromPrompt, worktreeOf, writersOf,
  type DemoAction, type DemoItem, type DemoState, type PanelTab,
} from './demo-state';
import { runDemoCommand, runningIn } from './demo-terminal';
import { countDiff } from './parts';
import { PHONE_SCENES } from './phone-scenes';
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
const EVERY_SCENE = [...SCENES, ...PHONE_SCENES];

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

  it('queues a message for an agent that is busy', () => {
    const { queue } = session(INITIAL_STATE, 'reconnect');
    const sent = run(INITIAL_STATE, { type: 'send', id: 'reconnect', text: 'And on Linux?' });
    expect(session(sent, 'reconnect').queue.slice(0, queue.length)).toEqual(queue);
    expect(session(sent, 'reconnect').queue.length).toBeGreaterThan(queue.length);
  });
});

describe('tasks', () => {
  const task = (state: DemoState, id: string) => {
    const found = state.tasks.find((t) => t.id === id);
    if (!found) throw new Error(`no task ${id}`);
    return found;
  };

  it('start by themselves when given to an agent, and end in review with a report', () => {
    const started = run(INITIAL_STATE, { type: 'assign', id: 'HAB-27', to: 'claude' });
    expect(task(started, 'HAB-27')).toMatchObject({ status: 'in_progress', assignee: 'claude', sessionId: started.sessions[0].id });
    expect(worktree(started, started.sessions[0].id).project).toBe('habit-rewards');
    expect(run(started, { type: 'assign', id: 'HAB-27', to: 'claude' })).toEqual(started);
    const done = task(ticks(started, 5), 'HAB-27');
    expect(done.status).toBe('in_review');
    expect(done.events.filter((e) => e.kind === 'comment').at(-1)?.from).toBe('claude');
  });

  it('stay put when given to a person', () => {
    const given = run(INITIAL_STATE, { type: 'assign', id: 'HAB-27', to: 'maya' });
    expect(task(given, 'HAB-27')).toMatchObject({ status: 'todo', assignee: 'maya', sessionId: null });
  });

  it('put an agent to work when a comment mentions it, and only then', () => {
    const said = run(INITIAL_STATE, { type: 'comment', id: 'HAB-21', text: 'Any news?' });
    expect(said.sessions).toHaveLength(INITIAL_STATE.sessions.length);
    const asked = run(said, { type: 'comment', id: 'HAB-21', from: 'maya', text: '@codex take a look' });
    expect(asked.sessions[0]).toMatchObject({ agent: 'codex', status: 'working', items: [{ text: 'take a look', from: 'maya' }] });
    const again = run(asked, { type: 'comment', id: 'HAB-21', text: '@Codex and add a test' });
    expect(again.sessions).toHaveLength(asked.sessions.length);
    expect(writersOf(again.sessions[0])).toEqual(['maya', 'nick']);
  });

  it('take a like back', () => {
    const like: DemoAction = { type: 'like', id: 'HAB-21', event: 0 };
    expect(task(run(INITIAL_STATE, like), 'HAB-21').events[0]).toMatchObject({ likes: ['nick'] });
    expect(task(run(INITIAL_STATE, like, like), 'HAB-21').events[0]).toMatchObject({ likes: [] });
  });
});

describe('quotes', () => {
  const quoted = run(settled, { type: 'add-quote', quote: { text: QUOTED }, askComment: true }, { type: 'comment-quote', comment: ' Why? ' });

  it('collect in the message box, each with its comment, and go out together', () => {
    const two = run(quoted, { type: 'add-quote', quote: { text: 'x', source: 'a.ts:1' } });
    const quotes = [{ text: QUOTED, comment: 'Why?' }, { text: 'x', source: 'a.ts:1' }];
    expect(two.quotes).toEqual(quotes);
    const sent = run(two, { type: 'send', id: 'quote', text: '' });
    expect(session(sent, 'quote').items.at(-1)).toEqual({ kind: 'user', text: '', quotes });
    expect(sent.quotes).toEqual([]);
    expect(run(two, { type: 'remove-quote', index: 0 }).quotes).toEqual([quotes[1]]);
  });

  it('belong to the open session', () => {
    expect(run(quoted, { type: 'send', id: 'sync', text: '' })).toBe(quoted);
    expect(run(quoted, { type: 'open-session', id: 'sync' }).quotes).toEqual([]);
  });

  it('make the agent change the files they are about', () => {
    const fixed = worktree(ticks(run(settled, { type: 'send', id: 'quote', text: SAY.review }), 5), 'quote');
    expect(fixed.diffs).toHaveLength(3);
    expect(fileLines(fixed, MESSAGE_LIST)).not.toEqual(fileLines(worktree(settled, 'quote'), MESSAGE_LIST));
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
  it('shows a file as the worktree has it, with every change in its place', () => {
    for (const state of [settled, ...EVERY_SCENE.map((scene) => ticks(run(sceneState(scene), ...scene.steps.map((s) => s.action)), 20))]) {
      for (const w of state.worktrees) {
        for (const { path, lines } of w.diffs) {
          const file = DEMO_FILES[w.project].find((f) => f.path === path)?.code.split('\n').length ?? 0;
          expect(fileLines(w, path).filter((l) => l.kind !== 'del').length, path).toBeGreaterThanOrEqual(Math.min(file, lines.length));
        }
      }
    }
    expect(fileLines(worktree(settled, 'quote'), MESSAGE_LIST)[COMMENT_LINE].text).toContain('onQuote');
  });

  const changes = run(settled, { type: 'set-scene', scene: { panel: { open: true, tabs: ['changes'], active: 'changes' } } });

  it('switches a tab between the file and its diff', () => {
    const open = run(changes, { type: 'open-tab', tab: `file:${MESSAGE_LIST}` });
    const diff = run(open, { type: 'toggle-diff', path: MESSAGE_LIST });
    expect(diff.panel).toEqual({ open: true, tabs: ['changes', `diff:${MESSAGE_LIST}`], active: `diff:${MESSAGE_LIST}` });
    expect(run(diff, { type: 'toggle-diff', path: MESSAGE_LIST }).panel).toEqual(open.panel);
  });

  it('opens a tab once, and falls back to its neighbour when closed', () => {
    const open = run(changes, { type: 'open-tab', tab: 'terminal' }, { type: 'open-tab', tab: 'changes' }, { type: 'open-tab', tab: 'terminal' });
    expect(open.panel).toEqual({ open: true, tabs: ['changes', 'terminal'], active: 'terminal' });
    expect(run(open, { type: 'close-tab', tab: 'terminal' }).panel.active).toBe('changes');
    expect(run(open, { type: 'close-tab', tab: 'terminal' }, { type: 'close-tab', tab: 'changes' }).panel.active).toBeNull();
  });

  describe('split in two', () => {
    const { panel } = INITIAL_STATE;

    it('opens a tab in the pane that has it, or in the one asked for', () => {
      const shell = run(INITIAL_STATE, { type: 'open-tab', tab: 'terminal' }).panel;
      expect(shell).toEqual({ ...panel, below: { ...panel.below, active: 'terminal' } });
      const file = run(INITIAL_STATE, { type: 'new-tab', below: true }, { type: 'open-tab', tab: `file:${MESSAGE_LIST}`, below: true });
      expect(file.panel.below?.tabs).toEqual([...(panel.below?.tabs ?? []), `file:${MESSAGE_LIST}`]);
      expect(run(file, { type: 'toggle-diff', path: MESSAGE_LIST }).panel.below?.active).toBe(`diff:${MESSAGE_LIST}`);
      expect(run(INITIAL_STATE, { type: 'open-tab', tab: 'changes', below: true }).panel).toEqual({ ...panel, active: 'changes' });
    });

    it('becomes one again when either pane has no tabs left', () => {
      const close = (tabs: PanelTab[]) => run(INITIAL_STATE, ...tabs.map((tab) => ({ type: 'close-tab', tab }) as const)).panel;
      expect(close(panel.below?.tabs ?? [])).toEqual({ open: true, tabs: panel.tabs, active: panel.active });
      expect(close(panel.tabs)).toEqual({ open: true, ...panel.below });
    });
  });

  it('belongs to the worktree, and is there again when you come back', () => {
    const away = run(INITIAL_STATE, { type: 'open-tab', tab: 'changes' }, { type: 'open-session', id: 'freeze' });
    expect(away.panel.active).toBe('tasks');
    expect(run(away, { type: 'open-session', id: 'quote' }).panel).toEqual({ ...INITIAL_STATE.panel, active: 'changes' });
    expect(run(INITIAL_STATE, { type: 'open-session', id: 'quote-review' }).panel).toBe(INITIAL_STATE.panel);
  });

  it('takes only what fits to a worktree that has none', () => {
    const open = run(INITIAL_STATE, { type: 'open-tab', tab: `file:${MESSAGE_LIST}` });
    expect(run(open, { type: 'open-session', id: 'sync' }).panel).toEqual({ open: true, tabs: ['changes', `file:${MESSAGE_LIST}`], active: `file:${MESSAGE_LIST}` });
    expect(run(open, { type: 'open-session', id: 'widget' }).panel).toEqual({ open: true, tabs: ['changes'], active: 'changes' });
  });

  it('lists folders before the files in them, and hides what is folded', () => {
    const paths = treeRows(DEMO_FILES['habit-rewards']).map((r) => r.path);
    expect(paths.slice(0, 3)).toEqual(['lib', 'lib/shop', 'lib/shop/price_tag.dart']);
    expect(paths.at(-1)).toBe('README.md');
    expect(treeRows(DEMO_FILES['habit-rewards'], new Set(['lib', 'site'])).map((r) => r.path)).toEqual(['lib', 'site', 'README.md']);
  });
});

describe('scenes', () => {
  it('do every step in time, in order, and end somewhere new', () => {
    for (const scene of EVERY_SCENE) {
      const times = scene.steps.map((s) => s.at);
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(Math.max(...times)).toBeLessThan(scene.ms);
      expect(run(sceneState(scene), ...scene.steps.map((s) => s.action))).not.toEqual(sceneState(scene));
    }
  });

  it('are each told on the phone in steps of their own, and in less time', () => {
    PHONE_SCENES.forEach((told, i) => {
      expect(told.steps, told.id).not.toBe(SCENES[i].steps);
      expect(told.ms, told.id).toBeLessThan(SCENES[i].ms);
    });
  });

  it('start with the sessions they need already finished, or about to ask', () => {
    const open = (id: string) => {
      const scene = SCENES.find((s) => s.id === id);
      if (!scene) throw new Error(`no scene ${id}`);
      return sceneState(scene);
    };
    expect(session(open('review'), 'quote').queue).toEqual([]);
    expect(openQuestion(session(open('steer'), 'freeze'))).toBeNull();
    expect(ticks(open('steer'), 2).notice).toMatchObject({ sessionId: 'freeze' });
  });

  it('only press what a scripted reply answers', () => {
    const said = (item: DemoItem) => item.kind === 'text' && item.text.includes('This window is a demo');
    for (const scene of EVERY_SCENE) {
      const end = ticks(run(sceneState(scene), ...scene.steps.map((s) => s.action)), 20);
      expect(end.sessions.filter((s) => s.items.some(said)).map((s) => s.title), scene.id).toEqual([]);
    }
  });
});

describe('phone notification', () => {
  const until = session(INITIAL_STATE, 'quote').queue.length;

  it('says who stopped, unless the phone is already on that chat', () => {
    expect(ticks(INITIAL_STATE, until).notice).toEqual({ sessionId: 'quote', at: '9:41' });
    expect(ticks(run(INITIAL_STATE, { type: 'open-session', id: 'quote' }), until).notice).toBeNull();
  });

  it('goes away when its session is opened', () => {
    expect(run(ticks(INITIAL_STATE, until), { type: 'open-session', id: 'quote' }).notice).toBeNull();
  });
});

describe('what a push says', () => {
  it('is the question or the reply, plain and short', () => {
    expect(noticeText(session(settled, 'freeze'))).toMatch(/^What should happen/);
    const text = noticeText(session(settled, 'quote'));
    expect(text.length).toBeLessThanOrEqual(100);
    expect(text).not.toMatch(/[*`[\n]/);
  });

  it('says how long ago it came', () => {
    expect(['2:04', '2:30', '7:30'].map((now) => agoLabel('2:04', now))).toEqual(['now', '26m ago', '5h ago']);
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

  it('knows which project it is in', () => {
    const there = worktree(settled, 'freeze');
    expect(runDemoCommand('ls', there, settled)).not.toEqual(answer('ls'));
    expect(runDemoCommand('flutter test', there, settled)).toContain('All 98 tests passed!');
  });
});

describe('a running terminal', () => {
  it('prints more as the agent edits, and keeps it after a commit', () => {
    const lines = (state: DemoState) => runningIn('terminal:test', worktree(state, 'quote'))?.lines ?? [];
    const before = lines(INITIAL_STATE);
    const after = lines(settled);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.length).toBeGreaterThan(before.length);
    expect(lines(run(settled, { type: 'commit', worktree: 'quote-replies', message: 'Quote' }))).toEqual(after);
    expect(runningIn('terminal', worktree(settled, 'quote'))).toBeNull();
  });

  it('gives the prompt back once its command is over', () => {
    expect(runningIn('terminal:dev', worktree(settled, 'quote'))?.finished).toBe(false);
    expect(runningIn('terminal:shop', worktree(settled, 'freeze'))?.finished).toBe(true);
  });
});
