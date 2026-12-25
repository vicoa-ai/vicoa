/** What a workspace's Changes tab was left on, saved per workspace on this device
 *  like its layout. */

import { z } from 'zod';

export type ChangesView = 'uncommitted' | 'branch';

export interface GitView {
  /** Its folder from the workspace's, `''` for the workspace's own; null until one
   *  is picked. */
  repo: string | null;
  view: ChangesView;
  /** Repository folder → full ref; one not in here is compared with its default
   *  branch. */
  bases: Record<string, string>;
}

export const DEFAULT_GIT_VIEW: GitView = { repo: null, view: 'uncommitted', bases: {} };

const gitViewSchema: z.ZodType<GitView> = z.object({
  repo: z.string().nullable(),
  view: z.enum(['uncommitted', 'branch']),
  bases: z.record(z.string()),
});

export function gitViewStorageKey(workspaceKey: string): string {
  return `vicoa.workspace-git.${workspaceKey}`;
}

export function loadGitView(storage: Pick<Storage, 'getItem'>, workspaceKey: string): GitView {
  try {
    const parsed = gitViewSchema.safeParse(JSON.parse(storage.getItem(gitViewStorageKey(workspaceKey)) ?? 'null'));
    return parsed.success ? parsed.data : DEFAULT_GIT_VIEW;
  } catch {
    return DEFAULT_GIT_VIEW; // Storage blocked, or not JSON: as if never used.
  }
}

export function saveGitView(storage: Pick<Storage, 'setItem'>, workspaceKey: string, view: GitView): void {
  try {
    storage.setItem(gitViewStorageKey(workspaceKey), JSON.stringify(view));
  } catch {
    // Storage full or blocked: the tab opens on its default next time.
  }
}

export function withBase(view: GitView, repo: string, base: string | null): GitView {
  const { [repo]: _previous, ...others } = view.bases;
  return { ...view, bases: base === null ? others : { ...others, [repo]: base } };
}
