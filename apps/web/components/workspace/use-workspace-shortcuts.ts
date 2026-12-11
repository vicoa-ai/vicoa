'use client';

import { useEffect, useRef } from 'react';
import { matchesShortcut } from '@/lib/desktop-shortcuts';
import { getDesktopConfig } from '@/lib/runtime-config';
import {
  activateTab,
  activeTab,
  allGroups,
  findGroup,
  openNewChat,
  setMaximized,
  splitWithTab,
  visibleRoot,
  type Group,
} from '@/lib/workspace/layout';
import type { WorkspaceApi } from './workspace-context';

function isTyping(target: EventTarget | null): boolean {
  const node = target instanceof HTMLElement ? target : null;
  if (!node) return false;
  const tag = node.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    node.isContentEditable ||
    node.closest('[data-terminal-pane]') !== null
  );
}

/**
 * The workspace's keyboard shortcuts. The ones the files panel had keep their
 * keys and now act on tabs: ⇧⌘D / ⇧⌘F / ⇧⌘O / ⇧⌘T open Changes / Files /
 * Tasks / a new terminal beside the chat, ⇧⌘N a new chat where the chats go,
 * ⌘W closes the focused tab, Ctrl+Tab cycles the focused group's tabs, ⌘J goes
 * to the terminal last used (desktop only, as before: these are the browser's
 * own on the web). ⌘P opens the file finder and ⌘E maximizes the focused group
 * (Esc or ⌘E again restores it) everywhere.
 *
 * Capture phase, like every other app chord, so the editor and the terminal
 * don't swallow them first.
 */
export function useWorkspaceShortcuts(api: WorkspaceApi): void {
  const apiRef = useRef(api);
  apiRef.current = api;

  useEffect(() => {
    const desktop = getDesktopConfig() !== null;

    const focusedGroup = (): Group | null => {
      const { layout } = apiRef.current;
      return findGroup(layout.root, layout.focusedGroupId);
    };
    /** Where "beside the chat" starts from: the focused group. */
    const fromGroupId = () => apiRef.current.layout.focusedGroupId;
    const terminalTabs = () =>
      allGroups(apiRef.current.layout.root).flatMap((g) => g.tabs.filter((t) => t.ref.kind === 'terminal'));

    // The terminal the caret was last in, so ⌘J goes back to the shell you were
    // using, not to whichever terminal tab sits last in the strip (new tabs open
    // beside the active one, so that is rarely the newest either).
    let lastTerminalId: string | null = null;
    const onFocusIn = (event: FocusEvent) => {
      const pane = event.target instanceof HTMLElement ? event.target.closest('[data-terminal-pane]') : null;
      const id = pane instanceof HTMLElement ? pane.dataset.terminalId : undefined;
      if (id) lastTerminalId = id;
    };

    const goToTerminal = () => {
      const ws = apiRef.current;
      const existing = terminalTabs();
      if (existing.length === 0) {
        ws.newTerminal(fromGroupId());
        return;
      }
      // The last one used, else one on screen, else the strip's last.
      const shown = new Set(allGroups(ws.layout.root).map((g) => g.activeTabId));
      const target =
        existing.find((t) => t.ref.kind === 'terminal' && t.ref.terminalId === lastTerminalId) ??
        existing.find((t) => shown.has(t.id)) ??
        existing[existing.length - 1];
      if (target.ref.kind !== 'terminal') return;
      const terminalId = target.ref.terminalId;
      ws.update((l) => activateTab(l, target.id));
      // The pane is revealed on the next paint; the provider retries until then.
      ws.focusTerminal(terminalId);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const ws = apiRef.current;
      const { layout } = ws;
      const folder = ws.identity.hasFolder;

      if (matchesShortcut(event, 'open-file-search')) {
        // Also keeps the browser's print dialog away from a session page.
        event.preventDefault();
        ws.openFileSearch();
        return;
      }
      if (matchesShortcut(event, 'focus-mode')) {
        event.preventDefault();
        if (layout.maximizedGroupId) {
          ws.update((l) => setMaximized(l, null));
        } else if (visibleRoot(layout).type === 'split') {
          const groupId = layout.focusedGroupId;
          ws.update((l) => setMaximized(l, groupId));
        }
        return;
      }
      if (matchesShortcut(event, 'split-right')) {
        // The focused tab moves to a new group on the right; a group's only
        // tab stays put (there would be nothing left behind).
        const group = focusedGroup();
        const tab = group ? activeTab(group) : null;
        if (!group || !tab || group.tabs.length < 2) return;
        event.preventDefault();
        ws.update((l) => splitWithTab(l, tab.id, group.id, 'right'));
        return;
      }
      if (!desktop) return;
      if (folder && matchesShortcut(event, 'open-diff')) {
        event.preventDefault();
        ws.openBeside({ kind: 'changes' }, fromGroupId());
        return;
      }
      if (folder && matchesShortcut(event, 'open-files')) {
        event.preventDefault();
        ws.openBeside({ kind: 'files' }, fromGroupId());
        return;
      }
      // The + menu's other two, offered as it offers them.
      if (ws.isOwner && matchesShortcut(event, 'open-tasks')) {
        event.preventDefault();
        ws.openBeside({ kind: 'tasks' }, fromGroupId());
        return;
      }
      if (ws.isOwner && ws.chats && ws.identity.cwd !== null && matchesShortcut(event, 'chat-new')) {
        event.preventDefault();
        const from = fromGroupId();
        ws.update((l) => openNewChat(l, from));
        return;
      }
      if (ws.canUseTerminal && matchesShortcut(event, 'terminal-new')) {
        event.preventDefault();
        ws.newTerminal(fromGroupId());
        return;
      }
      if (ws.canUseTerminal && matchesShortcut(event, 'terminal-focus')) {
        event.preventDefault();
        // Already in a terminal: stay there (⌘L is the way back to the chat).
        const inTerminal = event.target instanceof HTMLElement && event.target.closest('[data-terminal-pane]') !== null;
        if (!inTerminal) goToTerminal();
        return;
      }
      if (matchesShortcut(event, 'terminal-close')) {
        // ⌘W closes the focused group's tab. A chat's too: that only takes it
        // off screen, the session goes on.
        const group = focusedGroup();
        const tab = group ? activeTab(group) : null;
        if (!tab) return;
        event.preventDefault();
        ws.closeTab(tab.id);
        return;
      }
      if (event.ctrlKey && event.code === 'Tab' && !event.metaKey && !event.altKey) {
        const group = focusedGroup();
        if (!group || group.tabs.length < 2) return;
        event.preventDefault();
        event.stopPropagation();
        const index = group.tabs.findIndex((t) => t.id === group.activeTabId);
        const step = event.shiftKey ? -1 : 1;
        const next = group.tabs[(index + step + group.tabs.length) % group.tabs.length];
        ws.update((l) => activateTab(l, next.id));
        // The outgoing tab's body is hidden, taking the caret with it: a
        // terminal shown in its place gets it, so typing goes on there.
        if (next.ref.kind === 'terminal') ws.focusTerminal(next.ref.terminalId);
      }
    };

    // Esc leaves a maximized group, unless something on screen uses it first
    // (a menu, the find bar, an input): bubble phase, and only unhandled.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const ws = apiRef.current;
      if (!ws.layout.maximizedGroupId || isTyping(event.target)) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      ws.update((l) => setMaximized(l, null));
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keydown', onEscape);
    window.addEventListener('focusin', onFocusIn);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keydown', onEscape);
      window.removeEventListener('focusin', onFocusIn);
    };
  }, []);
}
