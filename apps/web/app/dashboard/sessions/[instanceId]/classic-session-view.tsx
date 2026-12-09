'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { FileCode, MessageCircle } from 'lucide-react';
import { ChatView, type ChatViewRenderContext } from '@/components/chat-view/chat-view';
import { DesktopWindowControlsSpacer, useDesktopWindows } from '@/components/desktop/window-chrome';
import { FileSearchPalette } from '@/components/dashboard/file-search-palette';
import {
  FilesGitPanel,
  FilesGitPanelToggle,
  usePanelState,
  type OpenFileRequest,
  type PanelPendingAction,
} from '@/components/files-git-panel';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { useSessionLiveness } from '@/lib/hooks/use-session-liveness';
import {
  comboInline,
  getShortcutCombo,
  matchesShortcut,
  shortcutHasModifier,
  subscribeShortcuts,
} from '@/lib/desktop-shortcuts';
import { getDesktopConfig } from '@/lib/runtime-config';
import { toAbsolutePath } from '@/lib/utils';

/**
 * The session page as it has been: one chat, with the files/git panel as a
 * right rail that can maximize over the transcript (focus mode, with a peek at
 * the chat beneath), the ⌘P file finder, and ⌘T for a terminal. The chat
 * itself is `ChatView`; this holds the panel around it.
 */
export function ClassicSessionView({ instanceId }: { instanceId: string }) {
  const storeEntry = useMessageStoreEntry(instanceId);
  const instance = storeEntry?.instance ?? null;
  // Someone else's session gets no panel: it reads the owner's machine. An
  // absent `is_owner` (an older backend) reads as the owner.
  const isOwner = instance?.is_owner !== false;
  const chatLiveState = useSessionLiveness(instance);

  const panel = usePanelState(instanceId);
  const isWindows = useDesktopWindows();
  // Handed to FilesGitPanel so a ⌘T pressed while the panel is closed can still
  // open a fresh terminal tab (see the keydown effect below).
  const pendingPanelActionRef = useRef<PanelPendingAction | null>(null);
  // ⌘P file finder (see the keydown effect below). Opening a picked file goes
  // through `openFileRequest`, whose bumped nonce makes the panel open it even
  // when it's already mounted / already showing another file.
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  const [openFileRequest, setOpenFileRequest] = useState<OpenFileRequest | null>(null);
  // Focus-mode chat peek (design A): temporarily reveal the chat beneath the
  // maximized file layer. `sticky` toggles from the header button; `hold` is the
  // spring-loaded key (peek while held). Either one reveals the chat.
  const [peekSticky, setPeekSticky] = useState(false);
  const [peekHold, setPeekHold] = useState(false);
  // The peek binding, spelled for this OS, for the header button's tooltip.
  // Post-mount (the ⌘-vs-Ctrl split reads `navigator`) and re-read on a rebind.
  const [peekHint, setPeekHint] = useState('');
  useEffect(() => {
    const read = () => setPeekHint(comboInline(getShortcutCombo('peek-chat')));
    read();
    return subscribeShortcuts(read);
  }, []);

  // Focus mode: the files/git panel covers the transcript as a full-width layer
  // between the header and composer (see the render below). Derived from the
  // shared panel state, so it's stable regardless of which session is on screen.
  // Never for someone else's session: the panel reads the owner's machine.
  const fileOverlay = isOwner && panel.open && panel.maximized && !panel.isOverlay;
  // Peek reveals the chat beneath the file layer (sticky button or held key).
  const peeking = peekSticky || peekHold;

  // ⌘T / ⌘⇧T open a fresh terminal tab even when the panel is closed. While the
  // panel is open FilesGitPanel owns these shortcuts, but it unmounts when the
  // panel closes — so its window listener is gone. Cover that gap here: open the
  // panel and flag a one-shot intent the panel runs on mount (it spawns the tab
  // and clears any reopened file so the terminal shows). Desktop-only, matching
  // FilesGitPanel — ⌘T collides with the browser's own new-tab in plain web.
  useEffect(() => {
    // The terminal runs on the owner's machine: nothing to open for anyone else.
    if (getDesktopConfig() === null || isWindows || !isOwner) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || panel.open) return; // panel open → FilesGitPanel handles it
      if (!matchesShortcut(e, 'terminal-new') && !matchesShortcut(e, 'terminal-new-focused')) {
        return;
      }
      e.preventDefault();
      pendingPanelActionRef.current = 'new-terminal';
      panel.setOpen(true);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isWindows, isOwner, panel.open, panel.setOpen]);

  // Open a file picked in the ⌘P finder: reveal the panel and hand it the path.
  // The bumped nonce makes the panel open it whether it was closed (opens on
  // mount) or already showing something else.
  // Depend on the stable `setOpen`, not the `panel` object — usePanelState
  // returns a fresh object every render, and this callback feeds the
  // FileLinkProvider value that every message's link renderer subscribes to.
  const { setOpen: setPanelOpen, setMaximized: setPanelMaximized, setActiveTab: setPanelTab } = panel;
  const handleOpenSearchedFile = useCallback((path: string, line?: number) => {
    setPanelOpen(true);
    setOpenFileRequest((prev) => ({ path, line, instanceId, nonce: (prev?.nonce ?? 0) + 1 }));
  }, [setPanelOpen, instanceId]);

  // ⌘P opens the file finder. Session-scoped and gated on a reachable machine —
  // the finder reads the live project index off the daemon, and picking a file
  // opens it in the files panel (both need the box online). Capture phase +
  // preventDefault also suppresses the browser's native ⌘P print in-session.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || !matchesShortcut(e, 'open-file-search')) return;
      e.preventDefault();
      if (!isOwner || !instance?.machine_id || chatLiveState === 'machine_offline') return;
      setFileSearchOpen((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOwner, instance?.machine_id, chatLiveState]);

  // Kill the window/document elastic bounce while the chat is open. The inner
  // scroller already sets overscroll-behavior:none, but Safari ignores that on
  // inner elements and bounces the window via scroll-chaining — so we also pin
  // it on <html>/<body>, scoped to this page (restored on unmount).
  useEffect(() => {
    const html = document.documentElement;
    const { body } = document;
    const prevHtml = html.style.overscrollBehavior;
    const prevBody = body.style.overscrollBehavior;
    html.style.overscrollBehavior = 'none';
    body.style.overscrollBehavior = 'none';
    return () => {
      html.style.overscrollBehavior = prevHtml;
      body.style.overscrollBehavior = prevBody;
    };
  }, []);

  // Switching sessions always drops any sticky peek.
  useEffect(() => {
    setPeekSticky(false);
  }, [instanceId]);
  useEffect(() => {
    if (!fileOverlay) setPeekSticky(false);
  }, [fileOverlay]);

  // Spring-loaded peek: hold the "Peek chat" shortcut (Settings → Keyboard
  // shortcuts, default `) to reveal the chat while held, release to snap back.
  // Only while focused. A window blur releases it (no stuck peek).
  //
  // Capture phase, like every other app chord: the file editor (CodeMirror) and
  // the terminal (xterm, which yields only a keydown the app already prevented)
  // see the key first otherwise, and turn it into text. A binding with no
  // modifier is itself a real keystroke, so that one still yields whenever the
  // caret is in a text surface.
  useEffect(() => {
    if (!fileOverlay) return;
    const isTyping = (el: EventTarget | null) => {
      const node = el instanceof HTMLElement ? el : null;
      const tag = node?.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        node?.isContentEditable === true
      );
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || !matchesShortcut(e, 'peek-chat')) return;
      if (isTyping(e.target) && !shortcutHasModifier('peek-chat')) return;
      e.preventDefault();
      setPeekHold(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      // Release on the binding's main key (its modifiers may already be up).
      if (e.code === getShortcutCombo('peek-chat').code) setPeekHold(false);
    };
    const onBlur = () => setPeekHold(false);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      setPeekHold(false);
    };
  }, [fileOverlay]);

  // Focus mode from the keyboard (default ⌘E), the toolbar button and the
  // divider double-click having been the only ways in or out. One binding, both
  // directions: a closed or side-by-side panel goes to focus mode, focus mode
  // drops back to the rail. `setMaximized` rather than `toggleMaximized`,
  // because `maximized` persists per session and may already be true under a
  // closed panel. Nothing to toggle on a narrow viewport, where an open panel
  // fills the window anyway (the toolbar hides its button there too).
  //
  // Capture phase, like every other app chord: the editor and the terminal see
  // the key first otherwise. No typing guard — dropping out of focus mode with
  // the caret in the file is the main thing this is for, and ⌘E is unambiguous.
  useEffect(() => {
    if (panel.isOverlay || !isOwner) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || !matchesShortcut(e, 'focus-mode')) return;
      e.preventDefault();
      if (fileOverlay) {
        setPanelMaximized(false);
      } else {
        setPanelOpen(true);
        setPanelMaximized(true);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [panel.isOverlay, isOwner, fileOverlay, setPanelOpen, setPanelMaximized]);

  // The branch row's line counts open the panel on its changes.
  const handleShowChanges = useCallback(() => {
    setPanelTab('git');
    setPanelOpen(true);
  }, [setPanelOpen, setPanelTab]);

  const renderPanel = (ctx: ChatViewRenderContext, overlay: boolean) => (
    <FilesGitPanel
      machineId={ctx.instance.machine_id ?? null}
      cwd={ctx.instance.project ?? null}
      homeDir={ctx.instance.home_dir ?? null}
      instanceId={instanceId}
      panel={panel}
      pendingAction={pendingPanelActionRef}
      openFileRequest={openFileRequest}
      agentWorking={ctx.agentWorking}
      overlay={overlay || undefined}
      canMaximize
    />
  );

  return (
    <ChatView
      instanceId={instanceId}
      onOpenFile={handleOpenSearchedFile}
      onShowChanges={handleShowChanges}
      headerTrailing={
        <>
          {/* Focus-mode peek toggle, beside the panel it looks past. Only
              shown while focused; hold ` for a momentary peek. */}
          {fileOverlay && (
            <button
              type="button"
              onClick={() => setPeekSticky((v) => !v)}
              aria-label={peeking ? 'Back to file' : 'Peek chat'}
              title={
                peeking
                  ? 'Back to file'
                  : peekHint
                    ? `Peek chat (hold ${peekHint} for a quick look)`
                    : 'Peek chat'
              }
              className={`inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded p-0 hover:bg-muted ${
                peeking ? 'text-foreground' : 'text-muted-foreground'
              }`}
            >
              {peeking ? <FileCode className="h-4 w-4" /> : <MessageCircle className="h-4 w-4" />}
            </button>
          )}
          {isOwner && <FilesGitPanelToggle open={panel.open} onToggle={panel.toggleOpen} />}
          {/* The files/git panel takes the window's right edge only as the right
              rail; reserve here when it's closed OR maximized into the center
              overlay (which no longer sits at the top-right edge). */}
          {(!panel.open || fileOverlay) && <DesktopWindowControlsSpacer />}
        </>
      }
      // Maximized files/git panel: a full-width layer over the transcript.
      // Peeking fades the layer out (and lets clicks through) to reveal the
      // live chat beneath — momentary or sticky; the file layer never
      // unmounts, so returning is instant and lossless.
      cover={
        fileOverlay
          ? (ctx) => (
              <div
                className={`absolute inset-0 z-20 transition-opacity duration-150 ${
                  peeking ? 'pointer-events-none opacity-0' : 'opacity-100'
                }`}
              >
                {renderPanel(ctx, true)}
              </div>
            )
          : undefined
      }
      aside={(ctx) => (
        <>
          {/* Right rail. When maximized the panel renders as the center overlay
              above instead, so skip the rail to avoid a second instance. */}
          {isOwner && panel.open && !fileOverlay && renderPanel(ctx, false)}
          {/* ⌘P file finder (opened by the keydown effect above). */}
          {isOwner && (
            <FileSearchPalette
              open={fileSearchOpen}
              onOpenChange={setFileSearchOpen}
              machineId={ctx.instance.machine_id ?? null}
              projectPath={toAbsolutePath(ctx.instance.project, ctx.instance.home_dir)}
              onOpenFile={handleOpenSearchedFile}
            />
          )}
        </>
      )}
    />
  );
}
