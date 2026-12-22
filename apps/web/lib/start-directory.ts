import type { MachineSummary } from '@/lib/backend-api';

/**
 * Older desktop apps started their daemon in the folder they were opened from,
 * and stored recent folders and selections still hold these.
 */
const LAUNCH_FOLDERS = [
  /^\/+$/,
  /^[a-z]:[\\/]*$/i,
  /^[a-z]:[\\/](?:program files(?: \(x86\))?|windows)(?:[\\/]|$)/i,
  /[\\/]appdata[\\/]local[\\/]programs(?:[\\/]|$)/i,
];

export function isLaunchFolder(path: string): boolean {
  const trimmed = path.trim();
  return LAUNCH_FOLDERS.some((pattern) => pattern.test(trimmed));
}

type MachineFolders = Pick<MachineSummary, 'recent_directories' | 'home_dir'>;

/** Most recent first. */
export function recentDirectoriesOf(machine: MachineFolders | null | undefined): string[] {
  return (machine?.recent_directories ?? []).filter((path) => !isLaunchFolder(path));
}

export function defaultDirectoryOf(machine: MachineFolders | null | undefined): string {
  return recentDirectoriesOf(machine)[0] || machine?.home_dir || '~/';
}
