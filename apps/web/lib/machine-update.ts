import type { MachineSummary } from '@/lib/backend-api';
import type { MachineBody } from '@/lib/ws-client';

/**
 * Fold a live `machine-update` (a canonical WS row) into a machine list: the
 * row is replaced where it stands, a machine not in the list yet goes last.
 * Never re-sorts, since the list's order is the owner's machine order; a
 * caller that wants another order sorts the result itself.
 *
 * The WS body and the REST `MachineSummary` disagree on two field names
 * (`id`→`machine_id`, `machine_metadata`→`metadata`) and the body omits the
 * top-level `recent_directories` and `position`. The names are mapped, recent
 * dirs recovered from the metadata blob (where the backend stores them), and
 * everything the body lacks kept from the existing row, so a heartbeat frame
 * never blanks a machine's recent folders or drops its rank.
 */
export function mergeMachineUpdate(list: MachineSummary[], body: MachineBody): MachineSummary[] {
  const existing = list.find((m) => m.machine_id === body.id);
  const metadata = body.machine_metadata ?? existing?.metadata ?? null;
  const recentFromMeta =
    metadata && Array.isArray((metadata as Record<string, unknown>).recent_directories)
      ? ((metadata as Record<string, unknown>).recent_directories as unknown[]).map(String)
      : undefined;
  const merged: MachineSummary = {
    ...(existing ?? { machine_id: body.id, recent_directories: [] }),
    machine_id: body.id,
    display_name: body.display_name,
    hostname: body.hostname,
    platform: body.platform,
    home_dir: body.home_dir,
    last_heartbeat_at: body.last_heartbeat_at,
    metadata,
    recent_directories: recentFromMeta ?? existing?.recent_directories ?? [],
  };
  return existing
    ? list.map((m) => (m.machine_id === body.id ? merged : m))
    : [...list, merged];
}
