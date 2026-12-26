import { describe, expect, it } from 'vitest';
import { INITIAL_STATE } from './demo-content';
import { branchFromPrompt, demoReducer, openQuestion, titleFromPrompt, type DemoState } from './demo-state';
import { runDemoCommand } from './demo-terminal';

const session = (state: DemoState, id: string) => {
  const found = state.sessions.find((s) => s.id === id);
  if (!found) throw new Error(`no session ${id}`);
  return found;
};

const ticks = (state: DemoState, n: number) =>
  Array.from({ length: n }).reduce<DemoState>((s) => demoReducer(s, { type: 'tick' }), state);

describe('demoReducer', () => {
  it('plays a working session to the end, then leaves it idle', () => {
    const queued = session(INITIAL_STATE, 'cart').queue.length;
    const done = session(ticks(INITIAL_STATE, queued), 'cart');
    expect(done.status).toBe('idle');
    expect(done.queue).toEqual([]);
  });

  it('returns the same state once nothing is working', () => {
    const settled = ticks(INITIAL_STATE, 20);
    expect(demoReducer(settled, { type: 'tick' })).toBe(settled);
  });

  it('waits on a question until it is answered, and takes one answer', () => {
    const waiting = ticks(INITIAL_STATE, 20);
    expect(openQuestion(session(waiting, 'passkeys'))).not.toBeNull();

    const answered = demoReducer(waiting, { type: 'answer', id: 'passkeys', option: 1 });
    expect(session(answered, 'passkeys').status).toBe('working');
    expect(openQuestion(session(answered, 'passkeys'))).toBeNull();
    expect(demoReducer(answered, { type: 'answer', id: 'passkeys', option: 0 }).sessions).toEqual(answered.sessions);
  });

  it('answers a message, and ignores an empty one', () => {
    const sent = demoReducer(INITIAL_STATE, { type: 'send', id: 'search', text: ' Try it on staging ' });
    expect(session(sent, 'search').items.at(-1)).toEqual({ kind: 'user', text: 'Try it on staging' });
    expect(session(ticks(sent, 2), 'search').status).toBe('idle');
    expect(demoReducer(INITIAL_STATE, { type: 'send', id: 'search', text: '  ' })).toBe(INITIAL_STATE);
  });

  it('moves a task to In Progress when a session starts on it, then to In Review', () => {
    const started = demoReducer(INITIAL_STATE, { type: 'start-task', id: 'SHOP-31', agent: 'claude' });
    const task = started.tasks.find((t) => t.id === 'SHOP-31');
    expect(task?.status).toBe('in_progress');
    expect(started.sessions[0].id).toBe(task?.sessionId);
    expect(demoReducer(started, { type: 'start-task', id: 'SHOP-31', agent: 'codex' })).toBe(started);
    expect(ticks(started, 5).tasks.find((t) => t.id === 'SHOP-31')?.status).toBe('in_review');
  });

  it('runs an automation once at a time and marks the run finished', () => {
    const running = demoReducer(INITIAL_STATE, { type: 'run-automation', id: 'triage' });
    const runs = (s: DemoState) => s.automations.find((a) => a.id === 'triage')?.runs ?? [];
    expect(runs(running)[0].running).toBe(true);
    expect(demoReducer(running, { type: 'run-automation', id: 'triage' })).toBe(running);
    expect(runs(ticks(running, 5))[0].running).toBe(false);
  });
});

describe('the follow-up the tour types', () => {
  const settled = ticks(INITIAL_STATE, 20);
  const typing = demoReducer(settled, { type: 'type-follow-up', id: 'cart' });

  it('waits for the first job to finish', () => {
    expect(demoReducer(INITIAL_STATE, { type: 'type-follow-up', id: 'cart' })).toBe(INITIAL_STATE);
    expect(typing.typing).toBe('cart');
  });

  it('is sent once, and its edits join the changes', () => {
    const sent = demoReducer(typing, { type: 'send-follow-up', id: 'cart' });
    expect(session(sent, 'cart').items.at(-1)?.kind).toBe('user');
    expect(sent.typing).toBeNull();
    const done = ticks(sent, 10);
    expect(session(done, 'cart').status).toBe('idle');
    expect(session(done, 'cart').diffs).toHaveLength(session(settled, 'cart').diffs.length + 1);
    expect(demoReducer(done, { type: 'type-follow-up', id: 'cart' })).toBe(done);
  });

  it('is dropped when someone takes over or the scene changes', () => {
    const stopped = demoReducer(typing, { type: 'stop-typing' });
    expect(demoReducer(stopped, { type: 'send-follow-up', id: 'cart' })).toBe(stopped);
    expect(demoReducer(typing, { type: 'set-scene', state: { view: 'tasks' } }).typing).toBeNull();
  });
});

describe('phone notification', () => {
  it('says who stopped, unless the phone is already on that chat', () => {
    const until = session(INITIAL_STATE, 'cart').queue.length;
    expect(ticks(INITIAL_STATE, until).notice).toEqual({ sessionId: 'cart', reason: 'done' });
    const reading = demoReducer(INITIAL_STATE, { type: 'open-session', id: 'cart' });
    expect(ticks(reading, until).notice).toBeNull();
  });

  it('goes away when its session is opened', () => {
    const notified = ticks(INITIAL_STATE, session(INITIAL_STATE, 'cart').queue.length);
    expect(demoReducer(notified, { type: 'open-session', id: 'cart' }).notice).toBeNull();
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
  it('answers known commands, clears, and says so when it does not know one', () => {
    expect(runDemoCommand('git  branch', 'fix/cart-rounding')).toEqual(['* fix/cart-rounding', '  main']);
    expect(runDemoCommand('clear', 'main')).toBe('clear');
    expect(runDemoCommand('sudo rm', 'main')[0]).toContain('"sudo"');
  });
});
