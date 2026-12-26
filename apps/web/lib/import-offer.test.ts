import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportableProject } from '@/lib/session-import';

const { listImportableProjects } = vi.hoisted(() => ({
  listImportableProjects: vi.fn<(machineId: string) => Promise<ImportableProject[]>>(),
}));
vi.mock('@/lib/session-import', async (original) => ({
  ...(await original<typeof import('@/lib/session-import')>()),
  listImportableProjects,
}));

import { loadImportOffer, offerWithin, type ImportOffer } from '@/lib/import-offer';

const machine = {
  machine_id: 'm1',
  recent_directories: [],
  metadata: { capabilities: ['session-import'] },
};
const found: ImportableProject = {
  id: 'p1',
  name: 'storefront',
  projectDir: '/work/storefront',
  agents: [{ agent: 'claude', apps: [], updatedAt: 0, sessionCount: 1 }],
  sessions: [{ machineId: 'm1', agent: 'claude', nativeId: 'a' }],
};

beforeEach(() => {
  vi.useFakeTimers();
  listImportableProjects.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('loadImportOffer', () => {
  it('offers the projects the machine has', async () => {
    listImportableProjects.mockResolvedValue([found]);
    expect(await loadImportOffer(machine)).toEqual({ projects: [found] });
  });

  it('does not ask a daemon that is too old', async () => {
    expect(await loadImportOffer({ ...machine, metadata: null })).toEqual({ hidden: 'unsupported' });
    expect(listImportableProjects).not.toHaveBeenCalled();
  });

  it('leaves the step out when there is nothing, or no answer', async () => {
    listImportableProjects.mockResolvedValueOnce([]);
    expect(await loadImportOffer(machine)).toEqual({ hidden: 'nothing_found' });
    listImportableProjects.mockRejectedValueOnce(new Error('offline'));
    expect(await loadImportOffer(machine)).toEqual({ hidden: 'failed' });
  });
});

describe('offerWithin', () => {
  it('gives up on a list that is still being read', async () => {
    const never = new Promise<ImportOffer>(() => undefined);
    const answer = offerWithin(never, 3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await answer).toEqual({ hidden: 'slow' });
  });

  it('returns a list that is ready without waiting', async () => {
    expect(await offerWithin(Promise.resolve({ projects: [found] }))).toEqual({ projects: [found] });
    expect(vi.getTimerCount()).toBe(0);
  });
});
