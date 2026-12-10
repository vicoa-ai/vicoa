'use client';

import { Plus } from 'lucide-react';

/** What a "+" starts a session in: a folder (optionally with one of its
    worktrees preselected) on `machineId`, the machine that folder is on, or a
    project, whose machine and folder the new-session page picks
    (`pickProjectMachine`), with `recentMachineId` — the machine of the
    project's newest session — as a hint. */
export type NewSessionTarget =
  | {
      directory: string;
      machineId?: string | null;
      worktreePath?: string;
      worktreeBranch?: string;
    }
  | { projectId: string; recentMachineId?: string | null };

/** Where a project or worktree header's "+" goes. Shared with the header rows
    themselves: an empty project or worktree row navigates here on click, since
    it has nothing to collapse. */
export function newSessionHref(target: NewSessionTarget): string {
  return `/dashboard/sessions/new?${newSessionParams(target).toString()}`;
}

/** The query `newSessionHref` puts on the page's URL; a new chat tab hands the
    same keys to the composer directly. */
export function newSessionParams(target: NewSessionTarget): URLSearchParams {
  if ('projectId' in target) {
    const params = new URLSearchParams({ projectId: target.projectId });
    if (target.recentMachineId) params.set('recentMachineId', target.recentMachineId);
    return params;
  }
  const params = new URLSearchParams({ directory: target.directory });
  if (target.machineId) params.set('machineId', target.machineId);
  if (target.worktreePath) params.set('worktreePath', target.worktreePath);
  if (target.worktreeBranch) params.set('worktreeBranch', target.worktreeBranch);
  return params;
}

/** Hover-revealed "+" on a project or worktree header: starts a session in that
    group's project folder. On a worktree header, `worktreePath` + `worktreeBranch`
    ride along so the new-session page opens on the project's root with that
    worktree preselected — the folder chip is always the project, never the
    worktree, so a removed worktree can't leave a dangling "project" behind.

    Reveal is driven by the parent header's `group/label` hover, so it must be
    rendered inside such a group. */
export function NewSessionButton({
  href,
  label,
  onNavigate,
}: {
  /** From `newSessionHref`. */
  href: string;
  label: string;
  onNavigate: (href: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onNavigate(href)}
      title={`New session in ${label}`}
      aria-label={`New session in ${label}`}
      className="shrink-0 rounded p-0.5 text-muted-foreground/50 opacity-0 transition-opacity hover:text-muted-foreground focus-visible:opacity-100 group-hover/label:opacity-100"
    >
      <Plus className="h-3 w-3" />
    </button>
  );
}
