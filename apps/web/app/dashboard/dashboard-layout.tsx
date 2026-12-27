'use client';

import { Suspense, useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, type ComponentType, type CSSProperties } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu';
import { BeforeChange } from '@/components/ui/before-change';
import { Kbd } from '@/components/ui/kbd';
import { isSliding, slideStep, stopSlide, widthStep } from '@/components/ui/slide-panel';
import { useChanged } from '@/lib/hooks/use-changed';
import { useMediaQuery } from '@/lib/hooks/use-media-query';
import { isEditableTarget } from '@/lib/editable-target';
import { playLayoutMotion } from '@/lib/layout-motion';
import { cn } from '@/lib/utils';
import {
  ListTodo,
  MessageCircle,
  LogOut,
  Key,
  Cog,
  BookOpen,
  Bot,
  Layers2,
  Plus,
  Sidebar,
  Flag,
  PanelLeft,
  Search,
  Settings,
} from 'lucide-react';
import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { AccountPlanItem, SidebarPlanButton } from '@/components/billing/account-plan-item';
import { UpgradeDialog } from '@/components/billing/upgrade-dialog';
import { MachineLimitDialog } from '@/components/desktop/machine-limit-dialog';
import { MENU_MAX_AGE_MS, refreshBillingSubscriptionIfOlderThan } from '@/lib/billing-subscription';
import { AccountMenuInvitations, InvitationDot } from '@/components/dashboard/account-menu-invitations';
import { AgentDashboardProvider, useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import useSWR from 'swr';
import type { AuthUser } from '@/lib/auth/user';
import { DashboardNavigationContext } from '@/lib/contexts/dashboard-navigation-context';
import { StartRemoteSessionDialog } from '@/components/dashboard/start-remote-session-dialog';
import { parseAskUserQuestionPayload } from '@/components/dashboard/ask-user-question-panel';
import { extractMessageOptions } from '@/components/ui/message-markdown-utils';
// import { getBillingPlanLabel } from '@/lib/billing';
import { ReportIssueDialog } from '@/components/dashboard/report-issue-dialog';
import { DiscordIcon } from '@/components/discord-icon';
import { DISCORD_APP_INVITE_URL } from '@/lib/constants/links';
import { OnboardingModal } from '@/components/dashboard/onboarding-modal';
import { DesktopSidebar } from '@/components/dashboard/desktop-sidebar';
import { SidebarSessions } from '@/components/dashboard/sidebar-sessions';
import { SessionImportProgress } from '@/components/dashboard/session-import-progress';
import { SetupChecklist } from '@/components/dashboard/setup-checklist';
import { SiteLogo } from '@/components/site-logo';
import { SidebarUsage } from '@/components/dashboard/sidebar-usage';
import { GlobalUsageProvider } from '@/lib/contexts/global-usage-context';
import { DeferredPaywall } from '@/components/dashboard/deferred-paywall';
import { DesktopSettingsSidebar, DESKTOP_LAST_APP_PATH_KEY } from '@/components/dashboard/desktop-settings-sidebar';
import { BrowserLayer } from '@/components/browser/browser-layer';
import { TerminalSessionsProvider, useTerminalSessions } from '@/components/terminal-pane/terminal-sessions';
import { matchesShortcut, comboKeycaps, getShortcutCombo } from '@/lib/desktop-shortcuts';
import { SearchPalette } from '@/components/dashboard/search-palette';
import { useHiddenSidebarNavItems } from '@/lib/sidebar-nav-pref';
import { useDesktopNotificationNavigation } from '@/lib/hooks/use-desktop-session-notifications';
import { useNotificationsOffToast } from '@/lib/hooks/use-notifications-off-toast';
import { DesktopConnectionBanner } from '@/components/dashboard/desktop-connection-banner';
import { DesktopChromeProvider } from '@/components/dashboard/desktop-chrome-context';
import { OpenSidebarButton } from '@/components/dashboard/page-header-lead';
import { PluginSidebarItems } from '@/components/plugins/plugin-sidebar-items';
import { PLUGIN_ROUTE_PREFIX } from '@/lib/plugins/sidebar';
import { PluginCatalogSync } from '@/components/plugins/plugin-catalog-sync';
import { PluginTrustGate } from '@/components/plugins/plugin-trust-gate';
import { DRAG_REGION, NO_DRAG } from '@/lib/app-region';
import { DesktopTitlebarLead, useDesktopWindowControls } from '@/components/desktop/window-chrome';
import type { AgentInstanceResponse } from '@/lib/backend-api';

const fetcher = (url: string) => fetch(url).then((res) => {
  if (!res.ok) {
    if (res.status === 401) return null;
    throw new Error('Failed to fetch');
  }
  return res.json();
});

// Desktop builds run their own local Next server with this flag set (same
// signal middleware.ts uses). Being a compile-time constant it's identical on
// server and client, so it can drive structural chrome choices (which sidebar
// to render) without hydration mismatches — and the feature-heavy web sidebar,
// with its /api/user SWR fetches, never mounts on desktop at all. Runtime
// state (local vs cloud mode) still comes from lib/runtime-config.ts inside
// the desktop components.
const IS_DESKTOP = process.env.NEXT_PUBLIC_VICOA_DESKTOP === '1';

const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 600;
const SIDEBAR_DEFAULT_WIDTH = 256; // w-64


/** Below Tailwind's `xl`, where the full sidebar is a drawer over the page. */
const NARROW_WINDOW = '(width < 80rem)';

const sidebarItemSelected = "bg-foreground/10 text-foreground";

/** The rail of icons the sidebar is put away to: `w-14`. */
const RAIL_WIDTH = 56;

/** Laid out at the open sidebar's width whatever the panel's, less its border:
 *  the panel's edge covers it, and nothing in it re-wraps or shifts. */
const STAYS_PUT = 'w-[calc(var(--sidebar-full)-1px)]';
const NOT_IN_RAIL = 'transition-[opacity,visibility] rail:invisible rail:opacity-0';

const NAV_ROW = 'w-full justify-start h-auto py-1.5 mt-1 text-xs overflow-hidden';
const NAV_ICON = 'h-4 w-4 mr-2';
/** An open row's width less its icon and the space around the two. */
const NAV_LABEL =
  'flex w-[calc(var(--sidebar-full)-73px)] shrink-0 items-center text-left transition-opacity rail:opacity-0';

/** Where the sidebar was: the room it took in the row, and the panel itself. */
interface SidebarBox {
  slot: number;
  width: number;
  left: number;
}

function NavRow({
  icon: Icon,
  label,
  title = label,
  selected = false,
  keys = null,
  className,
  ...button
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  title?: string;
  selected?: boolean;
  keys?: string[] | null;
  className?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant="subtle"
      title={title}
      className={cn(NAV_ROW, selected && sidebarItemSelected, className)}
      {...button}
    >
      <Icon className={NAV_ICON} />
      <span className={NAV_LABEL}>
        {label}
        {keys && <Kbd className="ml-auto" keys={keys} />}
      </span>
    </Button>
  );
}

/** Calls `run` when the page changes, its query included. In a component of its
 *  own because `useSearchParams` needs a Suspense boundary for prerender. */
function OnPageChange({ run }: { run: () => void }) {
  const page = `${usePathname()}?${useSearchParams()}`;
  useEffect(() => run(), [page, run]);
  return null;
}

function DashboardSidebar({
  isDrawerOpen,
  onDrawerOpen,
  onDrawerClose,
  activeTab,
  selectedInstanceId,
  onStartRemoteSession,
  onReportIssue,
  onOpenSearch,
  isCollapsed,
  onToggleCollapsed,
  sidebarWidth,
  onSidebarWidthChange,
}: {
  isDrawerOpen: boolean;
  onDrawerOpen: () => void;
  onDrawerClose: () => void;
  activeTab: string;
  selectedInstanceId: string | null;
  onStartRemoteSession: () => void;
  onReportIssue: () => void;
  onOpenSearch: () => void;
  isCollapsed: boolean;
  onToggleCollapsed: () => void;
  sidebarWidth: number;
  onSidebarWidthChange: (width: number) => void;
}) {
  const { api, billingSubscription, isStoredList } = useAgentDashboard();
  const { data: user } = useSWR<AuthUser>('/api/supabase-user', fetcher);
  const narrow = useMediaQuery(NARROW_WINDOW);
  const drawerOpen = isDrawerOpen && narrow === true;
  const inFull = narrow ? drawerOpen : !isCollapsed;
  const panelRef = useRef<HTMLDivElement>(null);

  // Nav rows the user has hidden in Settings → Appearance.
  const hiddenNav = useHiddenSidebarNavItems();

  // Platform-dependent (⌘ K vs Ctrl K) — computed post-mount to avoid a
  // server/client hydration mismatch.
  const [searchKeys, setSearchKeys] = useState<string[] | null>(null);
  useEffect(() => {
    setSearchKeys(comboKeycaps(getShortcutCombo('open-search')));
  }, []);

  // Archiving/deleting a session tears its terminals + persisted layout down;
  // the shared session list invokes this after the operation completes.
  const { closeSession: closeTerminalSession } = useTerminalSessions();

  // Dedupe in-flight "mark reviewed on open" inspections.
  const autoReviewingSessionIdsRef = useRef<Set<string>>(new Set());

  const isDraggingRef = useRef(false);
  const dragStartXRef = useRef(0);
  const dragStartWidthRef = useRef(0);
  const sidebarRef = useRef<HTMLElement>(null);
  const liveSidebarWidthRef = useRef(sidebarWidth);
  const pendingSidebarWidthRef = useRef<number | null>(null);
  const dragAnimationFrameRef = useRef<number | null>(null);

  const flushSidebarWidth = useCallback(() => {
    dragAnimationFrameRef.current = null;

    if (pendingSidebarWidthRef.current === null) {
      return;
    }

    const nextWidth = pendingSidebarWidthRef.current;
    pendingSidebarWidthRef.current = null;
    liveSidebarWidthRef.current = nextWidth;

    sidebarRef.current?.style.setProperty('--sidebar-width', `${nextWidth}px`);
  }, []);

  const scheduleSidebarWidth = useCallback((width: number) => {
    pendingSidebarWidthRef.current = width;

    if (dragAnimationFrameRef.current !== null) {
      return;
    }

    dragAnimationFrameRef.current = window.requestAnimationFrame(flushSidebarWidth);
  }, [flushSidebarWidth]);

  useEffect(() => {
    liveSidebarWidthRef.current = sidebarWidth;
  }, [sidebarWidth]);

  useEffect(() => {
    return () => {
      if (dragAnimationFrameRef.current !== null) {
        window.cancelAnimationFrame(dragAnimationFrameRef.current);
      }
    };
  }, []);

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingRef.current = true;
    dragStartXRef.current = e.clientX;
    dragStartWidthRef.current = liveSidebarWidthRef.current;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!isDraggingRef.current) return;
      const delta = moveEvent.clientX - dragStartXRef.current;
      const newWidth = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, dragStartWidthRef.current + delta));
      if (newWidth !== liveSidebarWidthRef.current || pendingSidebarWidthRef.current !== null) {
        scheduleSidebarWidth(newWidth);
      }
    };

    const onMouseUp = () => {
      isDraggingRef.current = false;

      if (dragAnimationFrameRef.current !== null) {
        window.cancelAnimationFrame(dragAnimationFrameRef.current);
        flushSidebarWidth();
      }

      if (liveSidebarWidthRef.current !== sidebarWidth) {
        onSidebarWidthChange(liveSidebarWidthRef.current);
      }

      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, [flushSidebarWidth, onSidebarWidthChange, scheduleSidebarWidth, sidebarWidth]);

  const router = useRouter();

  const userDisplayName = useMemo(() => {
    return user?.name || user?.email || 'User';
  }, [user]);

  const userEmail = user?.email || '';

  // The one identity object the sidebar renders. `<PrincipalAvatar>` owns the
  // whole fallback chain (stored image → initials → glyph), so there is no
  // separate initials computation here any more.
  const userPrincipal = useMemo(
    () => ({
      type: 'user' as const,
      id: user?.id,
      name: user?.name || user?.email,
      avatarImageUri: user?.avatarImageUri,
      emoji: user?.avatarEmoji,
      updatedAt: user?.updatedAt,
    }),
    [user],
  );

  const handleTabClick = useCallback((tab: string) => {
    if (tab === 'tasks') {
      router.push('/dashboard/tasks');
    } else if (tab === 'automation') {
      router.push('/dashboard/automation');
    } else if (tab === 'agents') {
      router.push('/dashboard/agents');
    } else if (tab === 'skills') {
      router.push('/dashboard/skills');
    }
    onDrawerClose();
  }, [router, onDrawerClose]);

  // Opening a session navigates + shows a spinner inside the shared list; here we
  // only do the web's smarter auto-review: mark an awaiting-input session
  // reviewed on open UNLESS its last message is still asking the user something.
  const handleSessionOpened = useCallback((instance: AgentInstanceResponse) => {
    const instanceId = instance.id;
    if (!api || isStoredList || instance.status !== 'AWAITING_INPUT' || autoReviewingSessionIdsRef.current.has(instanceId)) {
      return;
    }
    autoReviewingSessionIdsRef.current.add(instanceId);
    void api.getInstanceDetail(instanceId, 20)
      .then((detail) => {
        const lastMessage = detail.messages[detail.messages.length - 1];
        const hasAskUserQuestion = lastMessage ? Boolean(parseAskUserQuestionPayload(lastMessage)) : false;
        const hasOptions = lastMessage ? extractMessageOptions(lastMessage.content || '').options.length > 0 : false;
        if (hasAskUserQuestion || hasOptions) {
          return;
        }
        return api.updateAgentStatus(instanceId, { status: 'REVIEWED' }).catch((error) => {
          console.error(`Failed to mark ${instanceId} as REVIEWED:`, error);
        });
      })
      .catch((error) => {
        console.error(`Failed to inspect ${instanceId} before auto-review:`, error);
      })
      .finally(() => {
        autoReviewingSessionIdsRef.current.delete(instanceId);
      });
  }, [api, isStoredList]);

  // Not still open when the window is next narrow.
  useEffect(() => {
    if (narrow === false) onDrawerClose();
  }, [narrow, onDrawerClose]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!drawerOpen || !panel) return;
    const cameFrom = document.activeElement;
    let byKey = false;
    panel.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isEditableTarget(event.target)) return;
      byKey = true;
      onDrawerClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (byKey && cameFrom instanceof HTMLElement) cameFrom.focus({ preventScroll: true });
    };
  }, [drawerOpen, onDrawerClose]);

  // The panel's edge moves, and the row makes room for it on a wide window.
  // Nothing in it does: the edge passes over the labels and leaves the icons.
  const shownRef = useRef({ narrow, inFull });
  useLayoutEffect(() => {
    shownRef.current = { narrow, inFull };
  });

  const readSlide = (): SidebarBox | null => {
    const slot = sidebarRef.current;
    const panel = panelRef.current;
    const shown = shownRef.current;
    if (!slot || !panel || shown.narrow === null) return null;
    if (shown.narrow !== narrow && !isSliding(panel)) {
      // The stylesheet followed the window at once: this is what it showed.
      const full = Math.min(sidebarWidth, window.innerWidth * 0.85);
      const width = shown.inFull ? full : RAIL_WIDTH;
      return { slot: shown.narrow ? RAIL_WIDTH : width, width, left: 0 };
    }
    const { width, left } = panel.getBoundingClientRect();
    return { slot: slot.getBoundingClientRect().width, width, left };
  };

  const playSlide = (from: SidebarBox | null) => {
    const slot = sidebarRef.current;
    const panel = panelRef.current;
    if (!slot || !panel || !from) return;
    stopSlide(slot);
    stopSlide(panel);
    const way = inFull ? 'in' : 'out';
    const room = slot.getBoundingClientRect().width;
    const { width } = panel.getBoundingClientRect();
    // Over the page until it is all the way back.
    const onTop = { zIndex: 50, visibility: 'visible' };
    const slidePanel = () => {
      slideStep(panel, [onTop, onTop], way);
      if (room > 0) return widthStep(panel, from.width, width, way);
      return slideStep(panel, [{ translate: `${from.left}px` }, { translate: `${inFull ? 0 : -width}px` }], way);
    };
    if (room !== from.slot) void playLayoutMotion(() => [widthStep(slot, from.slot, room, way), slidePanel()]);
    else if (room === 0 || width !== from.width) slidePanel();
  };

  const sidebarStyle: CSSProperties & Record<'--sidebar-width', string> = {
    '--sidebar-width': `${sidebarWidth}px`,
  };
  const expand = narrow ? onDrawerOpen : onToggleCollapsed;
  const hide = narrow ? onDrawerClose : onToggleCollapsed;

  // The aside is the room the sidebar takes in the row: the rail's on a narrow
  // window, none on a phone. The panel lies over it, and over the page where it
  // is wider. All of that is CSS (`rail:` is in globals.css), so the first paint
  // is right before the window's width is known here.
  const sidebar = (
    <aside
      ref={sidebarRef}
      style={sidebarStyle}
      data-sidebar
      data-drawer={drawerOpen ? 'open' : 'shut'}
      data-column={isCollapsed ? 'rail' : 'full'}
      className={cn(
        'w-0 shrink-0 bg-surface-nav font-mono text-sm [--sidebar-full:min(var(--sidebar-width),85vw)] sm:w-14',
        !isCollapsed && 'xl:w-(--sidebar-full)',
      )}
    >
      <div
        aria-hidden
        onClick={onDrawerClose}
        className={cn(
          'fixed inset-0 z-50 bg-black/30 transition-opacity xl:hidden',
          !drawerOpen && 'pointer-events-none opacity-0',
        )}
      />

      <div
        ref={panelRef}
        role={drawerOpen ? 'dialog' : undefined}
        aria-label={drawerOpen ? 'Sidebar' : undefined}
        tabIndex={drawerOpen ? -1 : undefined}
        className={cn(
          'fixed inset-y-0 left-0 flex w-(--sidebar-full) flex-col overflow-clip border-r border-border bg-surface-nav outline-none transition-shadow rail:w-14 xl:z-50',
          drawerOpen ? 'z-50 shadow-xl xl:shadow-none' : 'max-sm:invisible max-sm:-translate-x-full',
        )}
      >
        <div className={cn('relative flex items-center justify-between pb-3 pl-5 pr-3 pt-2', STAYS_PUT)}>
          <Link href="/dashboard" onClick={onDrawerClose} tabIndex={inFull ? undefined : -1} className="flex items-center">
            {/* Its mark is a rail icon's size, at a rail icon's place. */}
            <SiteLogo className="h-6 transition-[clip-path] [clip-path:inset(0)] rail:[clip-path:inset(0_calc(100%-1rem)_0_0)]" />
          </Link>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn('h-8 w-8', NOT_IN_RAIL)}
            onClick={hide}
            title="Hide sidebar"
          >
            <Sidebar className="h-4 w-4" />
            <span className="sr-only">Hide sidebar</span>
          </Button>
          <button
            type="button"
            onClick={expand}
            className="group invisible absolute left-2 top-2 h-8 w-[39px] cursor-pointer rounded-md bg-surface-nav opacity-0 transition-opacity hover:opacity-100 focus-visible:opacity-100 rail:visible [@media(hover:none)]:opacity-100"
            aria-label="Open sidebar"
            title="Open sidebar"
          >
            <span className="flex size-full items-center justify-center rounded-md transition-colors group-hover:bg-foreground/[0.06] dark:group-hover:bg-foreground/10">
              <Sidebar className="h-4 w-4" />
            </span>
          </button>
        </div>

        <div className="px-2">
          {!hiddenNav.has('new-session') && (
            <NavRow
              icon={Plus}
              label="New Session"
              title="Start new session"
              className="mt-0"
              disabled={!api}
              onClick={() => { onStartRemoteSession(); onDrawerClose(); }}
            />
          )}

          {/* Human task backlog — distinct from Kanban (agent sessions). */}
          {!hiddenNav.has('tasks') && (
            <NavRow icon={ListTodo} label="Tasks" selected={activeTab === 'tasks'} onClick={() => handleTabClick('tasks')} />
          )}

          {/* Scheduled agent runs. */}
          {!hiddenNav.has('automations') && (
            <NavRow icon={AutomationIcon} label="Automations" selected={activeTab === 'automation'} onClick={() => handleTabClick('automation')} />
          )}

          {/* Saved agent presets (provider + model + instructions). Distinct
              from the session list below, which is what those agents are doing. */}
          {!hiddenNav.has('agents') && (
            <NavRow icon={Bot} label="Agents" selected={activeTab === 'agents'} onClick={() => handleTabClick('agents')} />
          )}

          {/* Agent skills installed per machine. */}
          {!hiddenNav.has('skills') && (
            <NavRow icon={Layers2} label="Skills" selected={activeTab === 'skills'} onClick={() => handleTabClick('skills')} />
          )}

          {/* Nav entries contributed by installed plugins (Tier 1). */}
          <PluginSidebarItems
            slot="nav"
            rowClassName={NAV_ROW}
            iconClassName={NAV_ICON}
            labelClassName={NAV_LABEL}
            selectedClassName={sidebarItemSelected}
            onNavigate={onDrawerClose}
          />

          {/* Workspace search across sessions, tasks, automations (also ⌘K). */}
          {!hiddenNav.has('search') && (
            <NavRow icon={Search} label="Search" keys={searchKeys} onClick={() => { onOpenSearch(); onDrawerClose(); }} />
          )}
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col">
          {/* What the rail has for the sessions, in the place of their heading:
              each waits for the other to be gone. */}
          <div className="invisible absolute left-2 top-1 w-[39px] opacity-0 transition-[opacity,visibility] duration-(--motion-press) rail:visible rail:opacity-100 rail:delay-(--motion-surface-out) rail:duration-(--motion-swap)">
            <Button
              variant="subtle"
              className={cn(NAV_ROW, 'mt-0', activeTab === 'session' && selectedInstanceId && sidebarItemSelected)}
              onClick={expand}
              title="Sessions"
              aria-label="Sessions"
            >
              <MessageCircle className={NAV_ICON} />
            </Button>
          </div>

          {/* Agent Sessions (shared with the desktop sidebar). Web enables
              infinite scroll and, like desktop, tears down a closed session's
              terminals. Worktree sub-grouping is available here too (opt-in via
              the Display → Worktree toggle) — it splits from stored session fields
              and doesn't need the local daemon; only the live `git worktree list`
              + worktree deletion stay desktop-only. ⌘-shortcuts stay off. */}
          <div className={cn('flex min-h-0 flex-1 flex-col', STAYS_PUT, NOT_IN_RAIL)}>
            <div className="h-px shrink-0 bg-muted/30" />
            <SidebarSessions
              selectedInstanceId={activeTab === 'session' ? selectedInstanceId : null}
              onSessionOpened={handleSessionOpened}
              onNavigate={onDrawerClose}
              onAfterCloseSession={closeTerminalSession}
              enableWorktrees
              enableInfiniteScroll
            />
            {/* Onboarding guide — floats just above the account row. It hides
                itself when signed-out. */}
            <div className="shrink-0 px-2 pb-2 pt-1">
              <SessionImportProgress />
              <SetupChecklist />
            </div>
          </div>
        </div>

        <div className={cn('p-1', STAYS_PUT)}>
          {user ? (
            <>
              <div className={NOT_IN_RAIL}>
                <SidebarUsage />
              </div>
              <div className="flex items-center gap-1">
                {/* As wide as the rail lets it be, so its highlight is not cut off. */}
                <div className="min-w-0 max-w-(--sidebar-full) flex-1 transition-[max-width] duration-(--motion-panel-in) ease-slide rail:max-w-[47px] rail:duration-(--motion-panel-out)">
                  <DropdownMenu
                    onOpenChange={(open) => {
                      if (open) refreshBillingSubscriptionIfOlderThan(MENU_MAX_AGE_MS);
                    }}
                  >
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        className="h-auto w-full justify-start overflow-hidden p-2"
                        title={inFull ? undefined : userDisplayName}
                      >
                        {/* Relative box for the pending-invitations dot. */}
                        <span className="relative mr-1 flex shrink-0">
                          <PrincipalAvatar principal={userPrincipal} size="md" />
                          <InvitationDot />
                        </span>
                        <div className="min-w-0 flex-1 text-left transition-opacity rail:opacity-0">
                          <div className="truncate text-xs">{user.name || user.email}</div>
                          <div className="mt-1 truncate text-xs text-muted-foreground">
                            {/* {billingPlanLabel} */}
                          </div>
                        </div>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align={inFull ? 'center' : 'start'}
                      side="top"
                      className="w-60 p-0 overflow-hidden rounded-xl border border-border/60 bg-popover text-popover-foreground shadow-xl font-mono text-xs"
                    >
                      <div className="px-4 py-3 bg-muted/40 flex items-center gap-3">
                        <PrincipalAvatar principal={userPrincipal} size="sm" />
                        <div className="min-w-0">
                          <div className="truncate text-foreground" title={userDisplayName}>{userDisplayName}</div>
                          {user.name && userEmail && (
                            <div className="mt-0.5 truncate text-[11px] text-muted-foreground" title={userEmail}>
                              {userEmail}
                            </div>
                          )}
                        </div>
                      </div>

                      <AccountPlanItem subscription={billingSubscription} className="mx-2 mt-2" />

                      {/* `empty:hidden`: a free account with no team and no invitation
                          gets no Teams row, so this wrapper must not leave a gap. */}
                      <div className="py-1 empty:hidden">
                        <AccountMenuInvitations
                          subscription={billingSubscription}
                          itemClassName="px-4 py-2.5 text-xs text-foreground/80"
                          rowClassName="px-4"
                        />
                      </div>

                      <DropdownMenuSeparator className="mx-4" />

                      <div className="py-1">
                        <DropdownMenuItem
                          asChild
                          className="cursor-pointer px-4 py-2.5 text-xs text-foreground/80"
                        >
                          <Link href="/dashboard/settings" className="flex w-full items-center gap-2">
                            <Cog className="h-4 w-4" />
                            <span>Settings</span>
                          </Link>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          asChild
                          className="cursor-pointer px-4 py-2.5 text-xs text-foreground/80"
                        >
                          <Link href="/docs" className="flex w-full items-center gap-2">
                            <BookOpen className="h-4 w-4" />
                            <div className="flex-1">Documentation</div>
                          </Link>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="cursor-pointer px-4 py-2.5 text-xs text-foreground/80"
                          onSelect={() => onReportIssue()}
                        >
                          <Flag className="h-4 w-4" />
                          <span>Report an issue</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          asChild
                          className="cursor-pointer px-4 py-2.5 text-xs text-foreground/80"
                        >
                          <a
                            href={DISCORD_APP_INVITE_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex w-full items-center gap-2"
                          >
                            <DiscordIcon className="h-4 w-4" />
                            <span>Join Discord</span>
                          </a>
                        </DropdownMenuItem>
                      </div>

                      <DropdownMenuSeparator className="mx-4" />

                      <div className="py-1">
                        <DropdownMenuItem
                          asChild
                          className="cursor-pointer px-4 py-2.5 text-xs text-foreground/80">
                          <Link href="/dashboard/api-keys" className="flex w-full items-center gap-2">
                            <Key className="h-4 w-4" />
                            API Keys
                          </Link>
                        </DropdownMenuItem>

                        <DropdownMenuItem
                          className="cursor-pointer px-4 py-2.5 text-xs text-foreground/80"
                          onSelect={async () => {
                            // Handle logout
                            const { signOutBrowser } = await import('@/lib/auth/sign-out');
                            await signOutBrowser();
                            window.location.href = '/';
                          }}
                        >
                          <LogOut className="h-4 w-4" />
                          <span>Log out</span>
                        </DropdownMenuItem>
                      </div>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                <div className={cn('ml-auto flex shrink-0 items-center gap-1', NOT_IN_RAIL)}>
                  {/* Free's plan, left of the Settings shortcut. */}
                  <SidebarPlanButton subscription={billingSubscription} />
                  {/* Settings shortcut beside the avatar — straight to the page,
                      skipping the account menu (session ask). */}
                  <Link
                    href="/dashboard/settings"
                    onClick={onDrawerClose}
                    title="Settings"
                    aria-label="Settings"
                    className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <Settings className="h-4 w-4" />
                  </Link>
                </div>
              </div>
            </>
          ) : (
            <div className={cn('p-2 text-center', NOT_IN_RAIL)}>
              <div className="text-sm text-muted-foreground">Not logged in</div>
            </div>
          )}
        </div>

        {/* Drag resize handle */}
        <div
          className="absolute bottom-0 right-0 top-0 z-[60] hidden w-1 cursor-col-resize transition-colors hover:bg-primary/30 active:bg-primary/50 sm:block rail:hidden"
          onMouseDown={handleDragStart}
        />
      </div>
    </aside>
  );

  return (
    <BeforeChange of={`${narrow}:${inFull}`} read={readSlide} play={playSlide}>
      <Suspense fallback={null}>
        <OnPageChange run={onDrawerClose} />
      </Suspense>
      {sidebar}
    </BeforeChange>
  );
}

/**
 * When the desktop sidebar is collapsed, the window's top-left corner belongs to
 * the middle (chat) panel. The macOS traffic lights sit there and the window has
 * no other titlebar, so we overlay a minimal strip: a drag region wide enough to
 * keep the window movable, the traffic-light inset, and an expand button. It sits
 * above the panel content (absolute) so the panels still fill the full height.
 */
function DesktopCollapsedTitlebar({ arrives, onExpand }: { arrives: boolean; onExpand: () => void }) {
  return (
    <div
      style={DRAG_REGION}
      className={cn('absolute left-0 top-0 z-30 flex h-11 items-center gap-1.5 pl-6 pr-1.5', arrives && 'motion-fade-in')}
    >
      <DesktopTitlebarLead />
      <span className="text-sm font-normal text-foreground">Vicoa</span>
      <button
        type="button"
        onClick={onExpand}
        style={NO_DRAG}
        title="Expand sidebar"
        aria-label="Expand sidebar"
        className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <PanelLeft className="h-4 w-4" />
      </button>
    </div>
  );
}

function DashboardContent({
  children
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();

  // App-shell pages own their full height, header, and internal scrolling, so
  // they render flush (no document padding) — otherwise the padding reads as a
  // stray top gap above their own h-11 header (and stacks under the Windows
  // titlebar strip). Document-style pages keep the scroll + padding default.
  const isFullHeightPage =
    pathname === '/dashboard/mobile' ||
    pathname === '/dashboard/automation' ||
    pathname === '/dashboard/tasks' ||
    pathname === '/dashboard/skills' ||
    pathname === '/dashboard/agents' ||
    !!pathname?.startsWith(PLUGIN_ROUTE_PREFIX) ||
    !!pathname?.match(/^\/dashboard\/sessions\/[^\/]+$/);
  if (isFullHeightPage) {
    return (
      <main className="flex-1 flex flex-col h-full overflow-hidden">
        {children}
      </main>
    );
  }

  // Default layout for other dashboard pages
  return (
    <main className="flex-1 overflow-y-auto p-4 lg:p-6 custom-scrollbar">
      {children}
    </main>
  );
}

type DashboardShellProps = {
  children: React.ReactNode;
  activeTab: string;
  selectedInstanceId: string | null;
  isDrawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  isDesktopSidebarCollapsed: boolean;
  setIsDesktopSidebarCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  handleStartRemoteSession: () => void;
  isSpawnDialogOpen: boolean;
  setIsSpawnDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
};

function DashboardShell({
  children,
  activeTab,
  selectedInstanceId,
  isDrawerOpen,
  openDrawer,
  closeDrawer,
  isDesktopSidebarCollapsed,
  setIsDesktopSidebarCollapsed,
  sidebarWidth,
  setSidebarWidth,
  handleStartRemoteSession,
  isSpawnDialogOpen,
  setIsSpawnDialogOpen,
}: DashboardShellProps) {
  const shellPathname = usePathname();
  const sidebarToggled = useChanged(isDesktopSidebarCollapsed);
  // Memoised: the session page reads this context, and a fresh object per
  // layout render would re-render it (and its whole transcript) on every
  // sidebar/WS-driven layout update.
  const desktopChrome = useMemo(
    () => ({
      isDesktop: IS_DESKTOP,
      sidebarCollapsed: isDesktopSidebarCollapsed,
      expandSidebar: () => setIsDesktopSidebarCollapsed(false),
    }),
    [isDesktopSidebarCollapsed, setIsDesktopSidebarCollapsed],
  );
  const isInstancePage = !!shellPathname?.match(/^\/dashboard\/sessions\/[^\/]+$/);
  const isSettingsPage = !!shellPathname?.startsWith('/dashboard/settings');
  // App-shell pages whose own top header IS the window titlebar: it renders
  // <DesktopCollapsedLead /> when the sidebar is hidden and is itself the drag
  // region (with NO_DRAG controls). They must NOT get the shell's floating
  // DesktopCollapsedTitlebar (the lead would double) nor the macOS drag overlay
  // (it would sit on top of the header and swallow the controls' clicks).
  const hasOwnHeaderChrome =
    isInstancePage ||
    shellPathname === '/dashboard/automation' ||
    shellPathname === '/dashboard/tasks' ||
    shellPathname === '/dashboard/skills' ||
    shellPathname === '/dashboard/agents' ||
    !!shellPathname?.startsWith(PLUGIN_ROUTE_PREFIX);
  // Frameless windows (Windows, and Linux unless the user kept their desktop
  // environment's title bar) draw their own min/max/close cluster fixed at the
  // top-right (DesktopWindowControls). Instance pages clear it via the chat/files
  // headers; every other page needs a reserved titlebar-height strip so its
  // content isn't overlapped. false on macOS/web and until mount.
  const hasWindowControls = useDesktopWindowControls();

  // Remember the last non-settings dashboard path so the settings sidebar's
  // "Back to app" returns exactly where the user left off.
  useEffect(() => {
    if (!IS_DESKTOP || !shellPathname || shellPathname.startsWith('/dashboard/settings')) return;
    try {
      window.sessionStorage.setItem(DESKTOP_LAST_APP_PATH_KEY, shellPathname);
    } catch {
      // sessionStorage unavailable — "Back to app" falls back to /dashboard.
    }
  }, [shellPathname]);
  // Kept for the spawn dialog below (StartRemoteSessionDialog needs the API +
  // a refetch hook). Per-session actions now live in the shared session list.
  const { api, refreshData } = useAgentDashboard();
  const [reportIssueOpen, setReportIssueOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  // ⌘K toggles the workspace search palette (web + desktop; rebindable).
  // Capture phase so it wins over focused inputs, like the ⌘, handler.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, 'open-search')) return;
      event.preventDefault();
      setSearchOpen((current) => !current);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
  // Desktop-local has no Next-server session; skip this fetch entirely.
  const { data: shellUser } = useSWR<AuthUser>(IS_DESKTOP ? null : '/api/supabase-user', fetcher);
  const shellUserEmail = shellUser?.email || '';

  return (
    <>
      <div className="flex h-screen max-w-full overflow-hidden">
        {IS_DESKTOP ? (
          isSettingsPage ? (
            <DesktopSettingsSidebar />
          ) : (
            <DesktopSidebar
              isCollapsed={isDesktopSidebarCollapsed}
              onToggleCollapsed={() => setIsDesktopSidebarCollapsed((current) => !current)}
              onOpenSearch={() => setSearchOpen(true)}
            />
          )
        ) : (
          <DashboardSidebar
            isDrawerOpen={isDrawerOpen}
            onDrawerOpen={openDrawer}
            onDrawerClose={closeDrawer}
            activeTab={activeTab}
            selectedInstanceId={selectedInstanceId}
            onStartRemoteSession={handleStartRemoteSession}
            onReportIssue={() => setReportIssueOpen(true)}
            onOpenSearch={() => setSearchOpen(true)}
            isCollapsed={isDesktopSidebarCollapsed}
            onToggleCollapsed={() => setIsDesktopSidebarCollapsed((current) => !current)}
            sidebarWidth={sidebarWidth}
            onSidebarWidthChange={setSidebarWidth}
          />
        )}

        <div className={cn('flex-1 flex flex-col min-w-0 overflow-hidden', IS_DESKTOP && 'relative bg-surface-canvas')}>
          {!IS_DESKTOP && !hasOwnHeaderChrome && (
            <div className="flex h-12 shrink-0 items-center gap-2 pl-2 sm:hidden">
              <OpenSidebarButton />
              <SiteLogo className="h-6" />
            </div>
          )}
          {/* Frameless: every non-instance page reserves a real titlebar-height
              strip (in flow, so content sits below it) so nothing is overlapped
              by the fixed min/max/close controls at the top-right. It's also a
              drag region, so it doubles as the draggable top edge. */}
          {IS_DESKTOP && hasWindowControls && !isInstancePage && (
            <div style={DRAG_REGION} className="h-11 shrink-0" aria-hidden />
          )}
          {/* On the chat page the header hosts the collapsed control inline (so
              the title flows after Vicoa + the panel icon); elsewhere there's no
              header, so float the overlay control instead. With our own window
              controls it overlays the reserved strip above. */}
          {IS_DESKTOP && isDesktopSidebarCollapsed && !hasOwnHeaderChrome && !isSettingsPage && (
            <DesktopCollapsedTitlebar arrives={sidebarToggled} onExpand={() => setIsDesktopSidebarCollapsed(false)} />
          )}
          {IS_DESKTOP && <DesktopConnectionBanner />}
          {/* No top-right controls to clear (macOS traffic lights sit over the
              sidebar; a system-decorated Linux window has its buttons outside
              the page), so pages without their own titlebar (dashboard home,
              kanban) just need a draggable top edge. Overlay (no layout shift) —
              nothing interactive lives in the top strip of these pages. Excluded
              for hasOwnHeaderChrome pages: their header is the drag region, and
              an overlay on top would swallow its controls' clicks. Frameless
              windows use the reserved in-flow strip above instead. */}
          {IS_DESKTOP && !hasWindowControls && !hasOwnHeaderChrome && !isSettingsPage && !isDesktopSidebarCollapsed && (
            <div style={DRAG_REGION} className="absolute inset-x-0 top-0 z-10 h-11" aria-hidden />
          )}
          <DesktopChromeProvider value={desktopChrome}>
            <DashboardContent>
              {children}
            </DashboardContent>
          </DesktopChromeProvider>
        </div>
      </div>

      <StartRemoteSessionDialog
        open={isSpawnDialogOpen}
        onOpenChange={setIsSpawnDialogOpen}
        api={api}
        onSessionRequested={refreshData}
      />

      <ReportIssueDialog
        open={reportIssueOpen}
        onOpenChange={setReportIssueOpen}
        userEmail={shellUserEmail}
      />

      <SearchPalette open={searchOpen} onOpenChange={setSearchOpen} />

      <UpgradeDialog />
      <DeferredPaywall />
      <MachineLimitDialog />
    </>
  );
}

export default function DashboardLayout({
  children
}: {
  children: React.ReactNode;
}) {
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isDesktopSidebarCollapsed, setIsDesktopSidebarCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidthState] = useState(SIDEBAR_DEFAULT_WIDTH);

  useEffect(() => {
    const saved = localStorage.getItem('sidebar-width');
    const parsed = saved ? parseInt(saved, 10) : NaN;
    if (Number.isFinite(parsed)) {
      setSidebarWidthState(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, parsed)));
    }
  }, []);

  const setSidebarWidth = useCallback((width: number) => {
    setSidebarWidthState(width);
    localStorage.setItem('sidebar-width', String(width));
  }, []);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null);
  const pathname = usePathname();

  const router = useRouter();

  const [isSpawnDialogOpen, setIsSpawnDialogOpen] = useState(false);

  // Function to open a session directly
  const openSession = useCallback((instanceId: string) => {
    router.push(`/dashboard/sessions/${instanceId}`);
  }, [router]);

  // ⌘, opens settings (desktop only; rebindable). Lives here so it works on
  // every dashboard route, including the settings pages themselves.
  useEffect(() => {
    if (!IS_DESKTOP) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, 'open-settings')) return;
      event.preventDefault();
      router.push('/dashboard/settings');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [router]);

  // Notification clicks: the shell focuses the window and hands us the
  // session route to open (desktop only; no-op on web — null bridge).
  useDesktopNotificationNavigation((path) => router.push(path));
  useNotificationsOffToast();

  const handleStartRemoteSession = useCallback(() => {
    router.push('/dashboard/sessions/new');
  }, [router]);

  const openDrawer = useCallback(() => setIsDrawerOpen(true), []);
  const closeDrawer = useCallback(() => setIsDrawerOpen(false), []);

  // Create navigation context value
  const navigationContextValue = useMemo(() => ({
    openSession,
    openSidebar: openDrawer,
  }), [openSession, openDrawer]);

  // Update active tab based on current route
  useEffect(() => {
    if (pathname === '/dashboard/kanban') {
      setActiveTab('agent-hub');
      setSelectedInstanceId(null);
    } else if (pathname === '/dashboard/tasks') {
      setActiveTab('tasks');
      setSelectedInstanceId(null);
    } else if (pathname === '/dashboard/automation') {
      setActiveTab('automation');
      setSelectedInstanceId(null);
    } else if (pathname === '/dashboard/skills') {
      setActiveTab('skills');
      setSelectedInstanceId(null);
    } else if (pathname === '/dashboard/agents') {
      setActiveTab('agents');
      setSelectedInstanceId(null);
    } else if (pathname.startsWith(PLUGIN_ROUTE_PREFIX)) {
      // A plugin page: its own sidebar row shows the selection, so clear the
      // built-in tab rather than leave the last one highlighted.
      setActiveTab('plugin');
      setSelectedInstanceId(null);
    } else if (pathname === '/dashboard/sessions/new') {
      setActiveTab('session');
      setSelectedInstanceId(null);
    } else if (pathname.startsWith('/dashboard/sessions/')) {
      setActiveTab('session');
      const instanceId = pathname.split('/').pop();
      if (instanceId) {
        setSelectedInstanceId(instanceId);
      }
    }
  }, [pathname]);

  // Auto collapse when going to agent hub page
  // useEffect(() => {
  //   if (pathname === '/dashboard/agent-hub') {
  //     setIsDesktopSidebarCollapsed(true);
  //     return;
  //   }

  //   setIsDesktopSidebarCollapsed(false);
  // }, [pathname]);

  return (
    <AgentDashboardProvider>
      <DashboardNavigationContext.Provider value={navigationContextValue}>
        {/* Terminal panes must outlive route changes (session switches), so
            their keep-alive provider wraps the whole dashboard shell. */}
        <TerminalSessionsProvider>
        <GlobalUsageProvider>
        <OnboardingModal />
        {/* Plugin system (Tier 1): keep the registry in sync with each machine's
            daemon, and surface the first-load trust prompt for new plugins. */}
        <PluginCatalogSync />
        <PluginTrustGate />
        <DashboardShell
          children={children}
          activeTab={activeTab}
          selectedInstanceId={selectedInstanceId}
          isDrawerOpen={isDrawerOpen}
          openDrawer={openDrawer}
          closeDrawer={closeDrawer}
          isDesktopSidebarCollapsed={isDesktopSidebarCollapsed}
          setIsDesktopSidebarCollapsed={setIsDesktopSidebarCollapsed}
          sidebarWidth={sidebarWidth}
          setSidebarWidth={setSidebarWidth}
          handleStartRemoteSession={handleStartRemoteSession}
          isSpawnDialogOpen={isSpawnDialogOpen}
          setIsSpawnDialogOpen={setIsSpawnDialogOpen}
        />
        </GlobalUsageProvider>
        </TerminalSessionsProvider>
        <BrowserLayer />
      </DashboardNavigationContext.Provider>
    </AgentDashboardProvider>
  );
}
