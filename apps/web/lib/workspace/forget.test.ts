import { describe, expect, it } from 'vitest';
import { listSavedTerminalKeys, saveTerminals } from '@/components/files-git-panel/panel-storage';
import { chatPlaceDraftKey, newChatDraftKey } from '@/lib/new-session-draft';
import { forgetWorkspacesIn } from './forget';
import { defaultLayout } from './layout';
import { panelLayoutKey } from './new-session-panel';
import { layoutStorageKey, saveLayout, treeStorageKey } from './persist';
import { terminalsKeyOf, workspaceIsIn, workspaceOfTerminals } from './workspace-key';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

const worktree = { machineId: 'mac', path: '/code/app-worktrees/fix/app' };

describe('workspaceIsIn', () => {
  it('takes the folder itself and what is below it', () => {
    expect(workspaceIsIn('mac:/code/app-worktrees/fix/app', worktree)).toBe(true);
    expect(workspaceIsIn('mac:/code/app-worktrees/fix/app/web', worktree)).toBe(true);
  });

  it('leaves out other folders, other machines and a workspace with no folder', () => {
    expect(workspaceIsIn('mac:/code/app', worktree)).toBe(false);
    expect(workspaceIsIn('mac:/code/app-worktrees/fix/app-two', worktree)).toBe(false);
    expect(workspaceIsIn('linux:/code/app-worktrees/fix/app', worktree)).toBe(false);
    expect(workspaceIsIn('session:mac', worktree)).toBe(false);
  });
});

describe('forgetWorkspacesIn', () => {
  it("drops what was saved for the folder's workspaces and nothing else", () => {
    const storage = memoryStorage();
    const kept: string[] = [];
    for (const key of ['mac:/code/app-worktrees/fix/app', 'mac:/code/app-worktrees/fix/app/web', 'mac:/code/app']) {
      saveLayout(storage, key, defaultLayout('s1'));
      saveLayout(storage, panelLayoutKey(key), defaultLayout('s1'));
      storage.setItem(treeStorageKey(key), '["src"]');
      storage.setItem(chatPlaceDraftKey(key), 'half a thought');
    }
    const main = 'mac:/code/app';
    kept.push(
      layoutStorageKey(main),
      layoutStorageKey(panelLayoutKey(main)),
      treeStorageKey(main),
      chatPlaceDraftKey(main),
      newChatDraftKey('d1'),
    );
    storage.setItem(newChatDraftKey('d1'), 'elsewhere');

    forgetWorkspacesIn(storage, worktree);

    const left = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    expect(left.sort()).toEqual(kept.sort());
  });
});

describe("a workspace's terminals", () => {
  it('are found again from the key they are saved under', () => {
    const storage = memoryStorage();
    const saved = { terminals: [{ cwd: '/code/app', machineId: 'mac', id: 't1' }], activeIndex: 0 };
    saveTerminals(storage, terminalsKeyOf('mac:/code/app'), saved);
    saveTerminals(storage, 'a-session-id', saved);
    expect(listSavedTerminalKeys(storage).map(workspaceOfTerminals)).toEqual(['mac:/code/app', null]);
  });
});
