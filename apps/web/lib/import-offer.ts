/**
 * The list is read during the agent scan, so the import step is usually ready at
 * once. When it isn't, or there is nothing to import, the step is left out rather
 * than shown empty.
 */

import type { MachineSummary } from '@/lib/backend-api';
import type { ImportHiddenReason } from '@/lib/desktop-telemetry';
import {
  listImportableProjects,
  machineSupportsSessionImport,
  type ImportableProject,
} from '@/lib/session-import';

export type ImportOffer = { projects: ImportableProject[] } | { hidden: ImportHiddenReason };

export const OFFER_WAIT_MS = 3_000;

export async function loadImportOffer(machine: MachineSummary): Promise<ImportOffer> {
  if (!machineSupportsSessionImport(machine)) return { hidden: 'unsupported' };
  try {
    const projects = await listImportableProjects(machine.machine_id);
    return projects.length > 0 ? { projects } : { hidden: 'nothing_found' };
  } catch {
    return { hidden: 'failed' };
  }
}

export async function offerWithin(
  offer: Promise<ImportOffer>,
  waitMs: number = OFFER_WAIT_MS,
): Promise<ImportOffer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooSlow = new Promise<ImportOffer>((resolve) => {
    timer = setTimeout(() => resolve({ hidden: 'slow' }), waitMs);
  });
  try {
    return await Promise.race([offer, tooSlow]);
  } finally {
    clearTimeout(timer);
  }
}
