import type { AutomationResponse, MachineSummary, ProjectResponse } from '@/lib/backend-api';
import { isMachineOnline } from '@/lib/session-liveness';
import { NO_PROJECT } from './group-by-project';

/**
 * The picked projects narrowed to the ones the picker still lists, plus "No
 * project". A project archived or unshared after it was picked would otherwise
 * keep the list matching nothing, with no row in the menu to unpick. Until the
 * project list has loaded (`null`) every pick stands, so a `?project=` link
 * isn't dropped before the list arrives.
 */
export function activeProjectFilter(
  picked: ReadonlySet<string>,
  projects: readonly { id: string }[] | null,
): Set<string> {
  if (projects === null) return new Set(picked);
  const known = new Set<string>([NO_PROJECT, ...projects.map((p) => p.id)]);
  return new Set([...picked].filter((value) => known.has(value)));
}

/**
 * An automation passes when it is filed in any picked project, or is filed
 * nowhere while "No project" is picked (nothing picked = every automation).
 */
export function matchesProjectFilter(
  automation: Pick<AutomationResponse, 'project_id'>,
  active: ReadonlySet<string>,
): boolean {
  return active.size === 0 || active.has(automation.project_id ?? NO_PROJECT);
}

export interface NewAutomationFolder {
  project: ProjectResponse;
  machineId: string;
  directory: string;
}

/**
 * Where "New automation" starts while projects are picked: the first picked
 * project (in the picker's order) with a folder on one of the caller's
 * machines that is online; failing that, the first with a folder on any of
 * them. Null when no picked project has a folder on the caller's machines (the
 * form then starts blank).
 */
export function newAutomationFolder(
  picked: readonly ProjectResponse[],
  machines: readonly Pick<MachineSummary, 'machine_id' | 'last_heartbeat_at'>[],
  now: number = Date.now(),
): NewAutomationFolder | null {
  const links = picked.flatMap((project) =>
    (project.directories ?? [])
      .filter((d) => machines.some((m) => m.machine_id === d.machine_id))
      .map((d) => ({ project, machineId: d.machine_id, directory: d.local_path })),
  );
  const online = links.find((link) =>
    machines.some((m) => m.machine_id === link.machineId && isMachineOnline(m, now)),
  );
  return online ?? links[0] ?? null;
}
