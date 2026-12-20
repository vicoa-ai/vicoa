import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorktreeSetupStepStatus } from '@/components/files-git-panel/rpc';
import { RpcError } from '@/lib/ws-client';
import {
  createSetupBadgeModel,
  EMPTY_SETUP_VIEW,
  POLL_MS,
  reportSetupRun,
  setupBadgeDisplay,
  START_GRACE_MS,
  type KnownSetupStatus,
  type SetupBadgeModel,
  type SetupBadgeView,
} from './worktree-setup-watch';

const NOW = Date.UTC(2026, 11, 20, 4, 0, 0);

function record(
  state: KnownSetupStatus['status'],
  steps: WorktreeSetupStepStatus[],
  finishedAt: number | null = state === 'running' ? null : NOW / 1000,
): KnownSetupStatus {
  return {
    status: state,
    worktree_path: '/home/nick/alpha-wt',
    source_repo: '/home/nick/alpha',
    started_at: NOW / 1000,
    finished_at: finishedAt,
    total: steps.length,
    commands: steps.map((s, i) => ({
      index: i + 1,
      command: `step ${i + 1}`,
      status: s,
      exit_code: s === 'ok' ? 0 : s === 'failed' ? 1 : null,
      duration_ms: null,
      timed_out: false,
      aborted: false,
    })),
    output_tail: '',
    log_path: '/home/nick/.vicoa/worktree_setup/x/output.log',
  };
}

const BEFORE_RUN_SETUP = null;

function repeatLast<T>(items: T[]): () => T {
  const left = [...items];
  return () => (left.length > 1 ? left.shift()! : left[0]);
}

function harness(reads: Array<KnownSetupStatus | null>, instanceId: string | null = 'alpha') {
  let view: SetupBadgeView = EMPTY_SETUP_VIEW;
  const nextRead = repeatLast(reads);
  const fetchStatus = vi.fn(async () => nextRead());
  const model: SetupBadgeModel = createSetupBadgeModel({
    instanceId,
    fetchStatus,
    onChange: (next) => {
      view = next;
    },
  });
  const shown = () => {
    const d = setupBadgeDisplay(view, Date.now());
    return d === null ? null : d.kind === 'refused' ? `line: ${d.label}` : d.label;
  };
  return { model, fetchStatus, shown, view: () => view };
}

const started = { started: true, already_running: false };

let models: SetupBadgeModel[] = [];
function track<T extends { model: SetupBadgeModel }>(h: T): T {
  models.push(h.model);
  return h;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  for (const m of models) m.stop();
  models = [];
  vi.useRealTimers();
});

describe('the setup badge after the new-session hand-off starts a run', () => {
  it('reads again with no reload, counts up, and ends at Setup done', async () => {
    const h = track(
      harness([
        BEFORE_RUN_SETUP,
        record('running', ['running', 'pending', 'pending']),
        record('running', ['ok', 'running', 'pending']),
        record('running', ['ok', 'ok', 'running']),
        record('succeeded', ['ok', 'ok', 'ok']),
      ]),
    );
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.shown()).toBeNull();

    await reportSetupRun('alpha', Promise.resolve(started));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.shown()).toBe('Setup 1/3');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(h.shown()).toBe('Setup 2/3');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(h.shown()).toBe('Setup 3/3');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(h.shown()).toBe('Setup done');

    const reads = h.fetchStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS * 10);
    expect(h.fetchStatus.mock.calls.length).toBe(reads);
  });

  it('ends at Setup failed when a command fails, and stops asking', async () => {
    const h = track(
      harness([
        BEFORE_RUN_SETUP,
        record('running', ['running', 'pending']),
        record('failed', ['failed', 'pending']),
      ]),
    );
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await reportSetupRun('alpha', Promise.resolve(started));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.shown()).toBe('Setup 1/2');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(h.shown()).toBe('Setup failed');
    const reads = h.fetchStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS * 10);
    expect(h.fetchStatus.mock.calls.length).toBe(reads);
  });

  it('shows Setup done for a run that ended before the first read, whatever the machine clock says', async () => {
    const longAgo = (NOW - 60 * 60 * 1000) / 1000;
    const h = track(harness([BEFORE_RUN_SETUP, record('succeeded', ['ok'], longAgo)]));
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await reportSetupRun('alpha', Promise.resolve(started));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.shown()).toBe('Setup done');
  });

  it('follows a run that was already in flight', async () => {
    const h = track(harness([BEFORE_RUN_SETUP, record('running', ['running'])]));
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await reportSetupRun('alpha', Promise.resolve({ started: false, already_running: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.shown()).toBe('Setup 1/1');
  });

  it('says nothing when no setup commands were left to run', async () => {
    const h = track(harness([BEFORE_RUN_SETUP]));
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await reportSetupRun('alpha', Promise.resolve({ started: false, already_running: false }));
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(h.shown()).toBeNull();
    expect(h.fetchStatus).toHaveBeenCalledTimes(1);
  });
});

describe('a run the machine refuses', () => {
  it('untrusted: shows the line and no badge', async () => {
    const h = track(harness([BEFORE_RUN_SETUP]));
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await reportSetupRun('alpha', Promise.reject(new RpcError('untrusted')));
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(h.shown()).toBe('line: Setup didn’t start');
    expect(h.view().refusal).toBe('untrusted');
    expect(h.view().status).toBeNull();
    expect(h.fetchStatus).toHaveBeenCalledTimes(1);
  });

  it('no answer: shows the line too, with its own reason', async () => {
    const h = track(harness([BEFORE_RUN_SETUP]));
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await reportSetupRun('alpha', Promise.reject(new Error('rpc timeout')));
    expect(h.shown()).toBe('line: Setup didn’t start');
    expect(h.view().refusal).toBe('error');
    const d = setupBadgeDisplay(h.view(), Date.now());
    expect(d?.kind === 'refused' && d.detail).toMatch(/couldn’t start/);
  });
});

describe('races and leftovers', () => {
  it('keeps asking while a just-started run still reads as none, then shows it', async () => {
    const h = track(harness([BEFORE_RUN_SETUP, null, null, record('running', ['running', 'pending'])]));
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await reportSetupRun('alpha', Promise.resolve(started));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.shown()).toBeNull();
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(h.shown()).toBe('Setup 1/2');
  });

  it('gives up once the grace has passed with no run recorded', async () => {
    const h = track(harness([BEFORE_RUN_SETUP]));
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await reportSetupRun('alpha', Promise.resolve(started));
    await vi.advanceTimersByTimeAsync(START_GRACE_MS + POLL_MS * 2);
    const reads = h.fetchStatus.mock.calls.length;
    expect(reads).toBeLessThanOrEqual(2 + Math.ceil(START_GRACE_MS / POLL_MS));
    await vi.advanceTimersByTimeAsync(POLL_MS * 10);
    expect(h.fetchStatus.mock.calls.length).toBe(reads);
    expect(h.shown()).toBeNull();
  });

  it('drops a read that was in flight when the run started, and keeps one poll', async () => {
    let answerFirst: (s: KnownSetupStatus | null) => void = () => {};
    const first = new Promise<KnownSetupStatus | null>((resolve) => {
      answerFirst = resolve;
    });
    let calls = 0;
    let view: SetupBadgeView = EMPTY_SETUP_VIEW;
    const fetchStatus = vi.fn(async () => {
      calls += 1;
      return calls === 1 ? first : record('running', ['running', 'pending']);
    });
    const model = createSetupBadgeModel({
      instanceId: 'alpha',
      fetchStatus,
      onChange: (next) => {
        view = next;
      },
    });
    models.push(model);
    model.refresh();
    await reportSetupRun('alpha', Promise.resolve(started));
    await vi.advanceTimersByTimeAsync(0);
    expect(setupBadgeDisplay(view, Date.now())).toEqual({ kind: 'badge', label: 'Setup 1/2' });

    answerFirst(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(view.status?.status).toBe('running');

    const before = fetchStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchStatus.mock.calls.length).toBe(before + 1);
  });

  it('a refresh while a poll is pending (tab shown again) adds no second poll', async () => {
    const h = track(harness([record('running', ['running', 'pending'])]));
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    h.model.refresh();
    h.model.refresh();
    const before = h.fetchStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(h.fetchStatus.mock.calls.length).toBe(before + 1);
  });

  it('ignores a notice for another session', async () => {
    const h = track(harness([BEFORE_RUN_SETUP, record('running', ['running'])]));
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await reportSetupRun('beta', Promise.resolve(started));
    await reportSetupRun('beta', Promise.reject(new RpcError('untrusted')));
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(h.shown()).toBeNull();
    expect(h.fetchStatus).toHaveBeenCalledTimes(1);
  });

  it('stops asking once the session is left mid-run, and ignores later notices', async () => {
    const h = harness([BEFORE_RUN_SETUP, record('running', ['running', 'pending'])]);
    h.model.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await reportSetupRun('alpha', Promise.resolve(started));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.shown()).toBe('Setup 1/2');
    h.model.stop();
    const reads = h.fetchStatus.mock.calls.length;
    await reportSetupRun('alpha', Promise.resolve(started));
    await vi.advanceTimersByTimeAsync(POLL_MS * 10);
    expect(h.fetchStatus.mock.calls.length).toBe(reads);
  });
});

describe('wiring', () => {
  const source = (rel: string) =>
    readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

  it('the hand-off reports the run it starts', () => {
    expect(source('../files-git-panel/use-worktree-setup-handoff.ts')).toMatch(
      /reportSetupRun\(\s*instanceId,\s*rpcWorktreeRunSetup\(/,
    );
  });

  it('the chat header gives the badge its session', () => {
    expect(source('../chat-view/chat-view.tsx')).toMatch(
      /<WorktreeSetupBadge\s+instanceId=\{instance\.id\}/,
    );
  });
});
