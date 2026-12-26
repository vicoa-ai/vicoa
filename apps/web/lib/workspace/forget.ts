import { chatPlaceDraftKey } from '@/lib/new-session-draft';
import { panelLayoutKey } from './new-session-panel';
import { layoutStorageKey, treeStorageKey } from './persist';
import { workspaceIsIn, type MachineFolder } from './workspace-key';

const SAVED_PER_WORKSPACE_PREFIXES = [
  layoutStorageKey(''),
  layoutStorageKey(panelLayoutKey('')),
  treeStorageKey(''),
  chatPlaceDraftKey(''),
];

/** So a worktree made at the same path later doesn't open with the old one's
 *  tabs. Unsaved file edits are kept: they may be the only copy. */
export function forgetWorkspacesIn(storage: Storage, folder: MachineFolder): void {
  const saved = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const name of saved) {
    if (name === null) continue;
    const forget = SAVED_PER_WORKSPACE_PREFIXES.some(
      (prefix) => name.startsWith(prefix) && workspaceIsIn(name.slice(prefix.length), folder),
    );
    if (forget) storage.removeItem(name);
  }
}
