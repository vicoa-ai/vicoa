/**
 * The session page's files panel kept, per session, whether it was open and
 * which files it had open. A workspace this device has no layout for yet
 * starts from that, once: the panel's files and its Files or Changes tab
 * become the side panel beside the chat, shown if the panel was open. The
 * panel's terminals don't come along; their shells were gone already.
 */

import { activateTab, defaultLayout, findTabByKey, focusGroup, openBeside, tabKey, type TabRef, type WorkspaceLayout } from './layout';

export interface LegacyPanel {
  open: boolean;
  /** The panel's last fixed tab, which it shared across sessions. */
  lastTab: 'files' | 'git';
  openFiles: ReadonlyArray<{ path: string; viewMode: 'edit' | 'diff' }>;
  activeFile: string | null;
}

/** The layout to start a workspace from, or null when the panel held nothing
 *  worth carrying over (it was closed with no files open). */
export function layoutFromLegacyPanel(instanceId: string, legacy: LegacyPanel): WorkspaceLayout | null {
  if (!legacy.open && legacy.openFiles.length === 0) return null;
  const base = defaultLayout(instanceId);
  const chatGroupId = base.root.id;
  const fixed: TabRef = legacy.lastTab === 'git' ? { kind: 'changes' } : { kind: 'files' };
  let layout = openBeside(base, fixed, chatGroupId);
  let active: TabRef = fixed;
  for (const file of legacy.openFiles) {
    const ref: TabRef = { kind: 'file', path: file.path, mode: file.viewMode };
    layout = openBeside(layout, ref, chatGroupId);
    if (file.path === legacy.activeFile) active = ref;
  }
  const shown = findTabByKey(layout.root, tabKey(active));
  if (shown) layout = activateTab(layout, shown.tab.id);
  return { ...focusGroup(layout, chatGroupId), sideHidden: !legacy.open };
}
