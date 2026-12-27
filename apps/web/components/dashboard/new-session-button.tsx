'use client';

import { Plus } from 'lucide-react';

/** What a "+" starts a session in: a project folder on `machineId`, with the
    worktree to preselect in its own fields (as `directory`, a removed worktree
    would leave a dangling project behind); or a project, whose machine and
    folder the new-session page picks (`pickProjectMachine`), with the machine
    of its newest session as a hint.

    A folder means the checkout in it, unless `worktree` says otherwise: `new`
    for a new worktree, `last` for whatever was picked last. */
export type NewSessionTarget =
  | {
      directory: string;
      machineId?: string | null;
      worktreePath?: string;
      worktreeBranch?: string;
      worktree?: 'new' | 'last';
    }
  | { projectId: string; recentMachineId?: string | null };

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
  if (target.worktree) params.set('worktree', target.worktree);
  return params;
}

/** Must be rendered inside a `group/label` element, whose hover reveals it. */
export function NewSessionButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      // The new chat may already be in front: its composer keeps the caret.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      title={`New session in ${label}`}
      aria-label={`New session in ${label}`}
      className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground/50 opacity-0 transition-opacity hover:text-muted-foreground focus-visible:opacity-100 group-hover/label:opacity-100"
    >
      <Plus className="h-3 w-3" />
    </button>
  );
}
