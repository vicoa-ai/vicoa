import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonError, importKey, type ImportItem } from '@/lib/session-import';
import { RpcError } from '@/lib/ws-client';

const { importSession, trackSessionsImported, toastError } = vi.hoisted(() => ({
  importSession: vi.fn<(item: ImportItem) => Promise<string>>(),
  trackSessionsImported: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock('@/lib/session-import', async (original) => ({
  ...(await original<typeof import('@/lib/session-import')>()),
  importSession,
}));
vi.mock('@/lib/desktop-telemetry', () => ({ trackSessionsImported }));
vi.mock('@/lib/toast', () => ({ toast: { error: toastError } }));

import { getImportProgress, getImportStates, importNow, startImport } from '@/lib/session-import-queue';

const item = (nativeId: string): ImportItem => ({ machineId: 'm1', agent: 'claude', nativeId });
const started = () => importSession.mock.calls.map(([sent]) => sent.nativeId);

function heldImports() {
  const open = new Map<string, (instanceId: string) => void>();
  importSession.mockImplementation(
    ({ nativeId }) => new Promise((resolve) => open.set(nativeId, resolve)),
  );
  return async (nativeId: string) => {
    open.get(nativeId)?.(`i-${nativeId}`);
    await vi.advanceTimersByTimeAsync(0);
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  importSession.mockReset().mockImplementation(async ({ nativeId }) => `i-${nativeId}`);
  trackSessionsImported.mockReset();
  toastError.mockReset();
});

afterEach(async () => {
  await vi.runAllTimersAsync();
  expect(getImportProgress()).toBeNull();
  vi.useRealTimers();
});

describe('startImport', () => {
  it('imports two at a time, in order, and reports how far it is', async () => {
    const end = heldImports();
    startImport([item('a'), item('b'), item('c')], 'onboarding');
    expect(started()).toEqual(['a', 'b']);
    expect(getImportProgress()).toEqual({ total: 3, done: 0 });

    await end('b');
    expect(started()).toEqual(['a', 'b', 'c']);
    expect(getImportProgress()).toEqual({ total: 3, done: 1 });

    await end('a');
    await end('c');
    expect(getImportProgress()).toEqual({ total: 3, done: 3 });
    expect(trackSessionsImported.mock.calls).toEqual([['onboarding', 3, 0]]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('adds to a running import, and skips what is already in it', async () => {
    const end = heldImports();
    startImport([item('a')], 'onboarding');
    startImport([item('a'), item('b'), item('c')], 'project_menu');
    expect(getImportProgress()).toEqual({ total: 3, done: 0 });
    expect(started()).toEqual(['a', 'b']);
    for (const id of ['a', 'b', 'c']) await end(id);
    expect(trackSessionsImported.mock.calls).toEqual([
      ['onboarding', 1, 0],
      ['project_menu', 2, 0],
    ]);
  });

  it('starts from zero when the last import has just finished', async () => {
    startImport([item('a')], 'onboarding');
    await vi.advanceTimersByTimeAsync(0);
    expect(getImportProgress()).toEqual({ total: 1, done: 1 });
    const end = heldImports();
    startImport([item('b')], 'machines');
    expect(getImportProgress()).toEqual({ total: 1, done: 0 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getImportProgress()).toEqual({ total: 1, done: 0 });
    await end('b');
  });

  it('tries again once when the connection drops', async () => {
    importSession.mockRejectedValueOnce(new RpcError('machine_offline'));
    startImport([item('a')], 'onboarding');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(started()).toEqual(['a', 'a']);
    expect(trackSessionsImported.mock.calls).toEqual([['onboarding', 1, 0]]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('says once how many failed, with the reason when they share one', async () => {
    importSession.mockImplementation(async ({ nativeId }) => {
      if (nativeId !== 'ok') throw new DaemonError('The session file is gone');
      return 'i-ok';
    });
    startImport([item('a'), item('ok'), item('b')], 'machines');
    await vi.advanceTimersByTimeAsync(0);
    expect(started()).toEqual(['a', 'ok', 'b']);
    expect(trackSessionsImported.mock.calls).toEqual([['machines', 1, 2]]);
    expect(toastError.mock.calls).toEqual([
      ["Couldn't import 2 sessions", { description: 'The session file is gone' }],
    ]);
  });

  it('leaves a transport code out of the toast', async () => {
    importSession.mockRejectedValue(new RpcError('rpc_failed'));
    startImport([item('a')], 'onboarding');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(toastError.mock.calls).toEqual([["Couldn't import 1 session", { description: undefined }]]);
  });
});

describe('what became of a session', () => {
  const stateOf = (nativeId: string) => getImportStates().get(importKey(item(nativeId)));

  it('is importing from the moment it is queued, then the session it became', async () => {
    const end = heldImports();
    startImport([item('s1'), item('s2'), item('s3')], 'history');
    expect(stateOf('s3')).toEqual({ phase: 'importing' });
    for (const id of ['s1', 's2', 's3']) await end(id);
    expect(stateOf('s3')).toEqual({ phase: 'done', instanceId: 'i-s3' });
  });

  it('is nothing again when the import failed', async () => {
    importSession.mockRejectedValue(new DaemonError('The session file is gone'));
    startImport([item('s4')], 'history');
    await vi.advanceTimersByTimeAsync(0);
    expect(stateOf('s4')).toBeUndefined();
  });
});

describe('importNow', () => {
  it('gives the session, without the progress card or a toast', async () => {
    await expect(importNow(item('n1'), 'history')).resolves.toBe('i-n1');
    expect(getImportProgress()).toBeNull();
    expect(trackSessionsImported.mock.calls).toEqual([['history', 1, 0]]);
  });

  it('throws why it failed', async () => {
    importSession.mockRejectedValue(new DaemonError('The session file is gone'));
    await expect(importNow(item('n2'), 'history')).rejects.toThrow('The session file is gone');
    expect(toastError).not.toHaveBeenCalled();
    expect(trackSessionsImported.mock.calls).toEqual([['history', 0, 1]]);
  });
});
