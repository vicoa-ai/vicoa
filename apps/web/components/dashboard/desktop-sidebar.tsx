'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import useSWR from 'swr';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Plus, Loader2, LogIn, LogOut, MessageCircle, ListTodo, BookOpen, Bot, Settings, Smartphone, Flag, Search } from 'lucide-react';
import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { BeforeChange } from '@/components/ui/before-change';
import { catchUpStep, stopSlide, widthStep } from '@/components/ui/slide-panel';
import { followAnimations, playLayoutMotion } from '@/lib/layout-motion';
import { cn } from '@/lib/utils';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { signOutBrowser } from '@/lib/auth/sign-out';
import { createClient } from '@/lib/auth/supabase-client';
import { getDesktopConfig, type DesktopRuntimeConfig } from '@/lib/runtime-config';
import type { AgentInstanceResponse } from '@/lib/backend-api';
import { getDesktopAuthBridge } from '@/lib/desktop-auth';
import { DRAG_REGION } from '@/lib/app-region';
import { useMobileSidebarHidden } from '@/lib/mobile-sidebar-pref';
import { useHiddenSidebarNavItems } from '@/lib/sidebar-nav-pref';
import { ReportIssueDialog } from '@/components/dashboard/report-issue-dialog';
import { DiscordIcon } from '@/components/discord-icon';
import { DISCORD_APP_INVITE_URL } from '@/lib/constants/links';
import { SidebarUpdateCallout } from '@/components/dashboard/sidebar-update-callout';
import { comboKeycaps, getShortcutCombo } from '@/lib/desktop-shortcuts';
import { SidebarSessions } from '@/components/dashboard/sidebar-sessions';
import { PluginSidebarItems } from '@/components/plugins/plugin-sidebar-items';
import { SessionImportProgress } from '@/components/dashboard/session-import-progress';
import { NavRow, NOT_IN_RAIL, RAIL_LABEL, RailButton, STAYS_PUT, type NavRowLook } from '@/components/dashboard/sidebar-rail';
import { useSidebarDrag } from '@/components/dashboard/use-sidebar-drag';
import { SetupChecklist } from '@/components/dashboard/setup-checklist';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { AccountMenuInvitations } from '@/components/dashboard/account-menu-invitations';
import { SidebarUsage } from '@/components/dashboard/sidebar-usage';
import type { AuthUser } from '@/lib/auth/user';
import { AccountPlanItem, SidebarPlanButton } from '@/components/billing/account-plan-item';
import { MENU_MAX_AGE_MS, refreshBillingSubscriptionIfOlderThan } from '@/lib/billing-subscription';
import { useTerminalSessions } from '@/components/terminal-pane/terminal-sessions';

const NAV: NavRowLook = {
  rowClassName: 'w-full justify-start h-auto py-1.5 mb-0.5 text-xs font-normal overflow-hidden',
  iconClassName: 'h-4 w-4 mr-1.5',
  labelClassName: `${RAIL_LABEL} w-[calc(var(--sidebar-full)-71px)]`,
  selectedClassName: 'bg-foreground/[0.08] dark:bg-foreground/10 text-foreground',
};

/** 39px: the rail's 56 less its edge line and `p-2`, so the account button's
 *  highlight isn't cut off. */
const ACCOUNT_BUTTON =
  'min-w-0 max-w-(--sidebar-full) flex-1 transition-[max-width] duration-(--motion-panel-in) ease-slide rail:max-w-[39px] rail:duration-(--motion-panel-out)';

// Desktop sidebar is user-resizable; width persists across reloads. Clamp keeps
// the session list usable without letting it eat the chat/files panels.
const DESKTOP_SIDEBAR_BOUNDS = { min: 200, max: 480 };
const DESKTOP_SIDEBAR_DEFAULT_WIDTH = 256; // w-64
const DESKTOP_SIDEBAR_WIDTH_KEY = 'desktop-sidebar-width';

const clampSidebarWidth = (width: number) =>
  Math.min(DESKTOP_SIDEBAR_BOUNDS.max, Math.max(DESKTOP_SIDEBAR_BOUNDS.min, width));

/**
 * Minimal sidebar for the desktop app: an OS titlebar, "New session" + nav, the
 * shared session list, and an account area. The plan and its Upgrade live in
 * the cloud-mode account area only: desktop-local mode has no Supabase session,
 * so it gets no billing, no upgrade prompts and no `/api/user` SWR, whose
 * endpoints would all fail.
 *
 * The session list itself is the shared `<SidebarSessions>` component (also used
 * by the web dashboard). Desktop turns on its extra capabilities: worktree
 * sub-grouping (backed by the local daemon) and the ⌘-key session shortcuts.
 */
export function DesktopSidebar({
  isCollapsed,
  onCollapsedChange,
  onOpenSearch,
}: {
  isCollapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  onOpenSearch: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const mobileHidden = useMobileSidebarHidden();
  // Nav rows the user has hidden in Settings → Appearance.
  const hiddenNav = useHiddenSidebarNavItems();
  const { api, isStoredList, updateInstanceStatus } = useAgentDashboard();

  // Archiving/completing/deleting a session tears its terminals + persisted
  // layout down. On desktop the ptys run against the LOCAL daemon, so leaving
  // them alive keeps real shell processes running until the app quits — kill
  // them here just as the web dashboard does.
  const { closeSession: closeTerminalSession } = useTerminalSessions();

  // Platform-dependent (⌘ K vs Ctrl K) — computed post-mount to avoid a
  // server/client hydration mismatch.
  const [searchKeys, setSearchKeys] = useState<string[] | null>(null);
  useEffect(() => {
    setSearchKeys(comboKeycaps(getShortcutCombo('open-search')));
  }, []);

  // The shared list highlights the selected row and clears its nav spinner off
  // this id; on desktop the open session is the one in the URL.
  const selectedInstanceId = useMemo(
    () => pathname?.match(/^\/dashboard\/sessions\/([^/]+)$/)?.[1] ?? null,
    [pathname],
  );

  // Opening an awaiting-input session marks it reviewed (optimistic local flip
  // first so the blue dot clears immediately, then the API call; the WS stream
  // reconciles either way). Navigation itself is handled inside the shared list.
  const handleSessionOpened = useCallback((instance: AgentInstanceResponse) => {
    if (instance.status === 'AWAITING_INPUT' && api && !isStoredList) {
      updateInstanceStatus(instance.id, 'REVIEWED');
      void api.updateAgentStatus(instance.id, { status: 'REVIEWED' }).catch((error) => {
        console.error(`Failed to mark ${instance.id} as reviewed:`, error);
      });
    }
  }, [api, isStoredList, updateInstanceStatus]);

  // Runtime config is client-only (preload-injected); read it after mount so the
  // SSR pass — which renders this sidebar in desktop builds — stays consistent.
  // Until then the account area renders an empty placeholder.
  const [config, setConfig] = useState<DesktopRuntimeConfig | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setConfig(getDesktopConfig());
    setMounted(true);
  }, []);

  // Default on SSR: localStorage read post-mount keeps the first client paint
  // identical to the server.
  const [width, setWidth] = useState(DESKTOP_SIDEBAR_DEFAULT_WIDTH);
  const asideRef = useRef<HTMLElement>(null);
  const expand = () => onCollapsedChange(false);

  useEffect(() => {
    const saved = window.localStorage.getItem(DESKTOP_SIDEBAR_WIDTH_KEY);
    const parsed = saved ? parseInt(saved, 10) : NaN;
    if (Number.isFinite(parsed)) setWidth(clampSidebarWidth(parsed));
  }, []);

  const { startDrag, draggingRef } = useSidebarDrag({
    sidebarRef: asideRef,
    property: '--sidebar-full',
    width,
    inRail: isCollapsed,
    bounds: DESKTOP_SIDEBAR_BOUNDS,
    onRailChange: onCollapsedChange,
    onWidthChange: (next) => {
      setWidth(next);
      window.localStorage.setItem(DESKTOP_SIDEBAR_WIDTH_KEY, String(next));
    },
  });

  const slide = (from: number) => {
    const aside = asideRef.current;
    if (!aside) return;
    stopSlide(aside);
    const to = aside.getBoundingClientRect().width;
    if (draggingRef.current && !isCollapsed) {
      void followAnimations([catchUpStep(aside, from - to)]);
      return;
    }
    void playLayoutMotion(() => [widthStep(aside, from, to, isCollapsed ? 'out' : 'in')]);
  };

  const sidebarStyle: CSSProperties & Record<'--sidebar-full', string> = { '--sidebar-full': `${width}px` };

  return (
    <BeforeChange of={isCollapsed} read={() => asideRef.current?.getBoundingClientRect().width ?? 0} play={slide}>
      <aside
        ref={asideRef}
        style={sidebarStyle}
        data-sidebar="desktop"
        data-column={isCollapsed ? 'rail' : 'full'}
        className={cn(
          'relative z-10 h-full shrink-0 bg-surface-canvas font-mono text-sm',
          isCollapsed ? 'w-14' : 'w-[calc(var(--sidebar-full)+var(--motion-lag))]',
        )}
      >
        {/* The sidebar's own colour, faded out in the rail: the window's corner is
            wider than the rail, so a rail in another colour than the page would
            look cut off under it. */}
        <div
          aria-hidden
          className="absolute inset-0 bg-surface-nav transition-opacity duration-(--motion-panel-in) rail:opacity-0 rail:duration-(--motion-panel-out)"
        >
          <div className="h-11 border-b border-r border-b-border/60 border-r-border" />
        </div>
        <div aria-hidden className="absolute bottom-0 right-0 top-11 w-px bg-border" />

        <div className="absolute inset-0 flex flex-col overflow-clip">
          {/* Leaves room for `DesktopTitlebarCorner`. */}
          <div style={DRAG_REGION} className="h-11 shrink-0" aria-hidden />

          <div className="px-2">
            {!hiddenNav.has('new-session') && (
              <NavRow {...NAV} icon={Plus} label="New Session" title="Start new session" onClick={() => router.push('/dashboard/sessions/new')} />
            )}
            {!mobileHidden && (
              <NavRow {...NAV} icon={Smartphone} label="Vicoa Mobile" selected={pathname === '/dashboard/mobile'} onClick={() => router.push('/dashboard/mobile')} />
            )}
            {/* Human task backlog — distinct from the session list below. */}
            {!hiddenNav.has('tasks') && (
              <NavRow {...NAV} icon={ListTodo} label="Tasks" selected={pathname === '/dashboard/tasks'} onClick={() => router.push('/dashboard/tasks')} />
            )}
            {/* Scheduled agent runs. */}
            {!hiddenNav.has('automations') && (
              <NavRow {...NAV} icon={AutomationIcon} label="Automations" selected={pathname === '/dashboard/automation'} onClick={() => router.push('/dashboard/automation')} />
            )}
            {/* Saved agent presets (provider + model + instructions). Distinct from
                the session list below, which is what those agents are doing. */}
            {!hiddenNav.has('agents') && (
              <NavRow {...NAV} icon={Bot} label="Agents" selected={pathname === '/dashboard/agents'} onClick={() => router.push('/dashboard/agents')} />
            )}
            {/* Agent skills installed per machine. */}
            {!hiddenNav.has('skills') && (
              <NavRow {...NAV} icon={BookOpen} label="Skills" selected={pathname === '/dashboard/skills'} onClick={() => router.push('/dashboard/skills')} />
            )}
            {/* Nav entries contributed by installed plugins (Tier 1). */}
            <PluginSidebarItems slot="nav" {...NAV} />
            {/* Workspace search across sessions, tasks, automations (also ⌘K). */}
            {!hiddenNav.has('search') && <NavRow {...NAV} icon={Search} label="Search" keys={searchKeys} onClick={onOpenSearch} />}
          </div>

          <div className="relative flex min-h-0 flex-1 flex-col">
            <RailButton {...NAV} icon={MessageCircle} label="Sessions" selected={!!selectedInstanceId} className="top-0" onClick={expand} />

            <div className={cn('flex min-h-0 flex-1 flex-col', STAYS_PUT, NOT_IN_RAIL)}>
              <div className="bg-muted/30 h-px" />
              {/* Session list (shared with the web dashboard). */}
              <SidebarSessions
                selectedInstanceId={selectedInstanceId}
                onSessionOpened={handleSessionOpened}
                onAfterCloseSession={closeTerminalSession}
                enableWorktrees
                enableKeyboardShortcuts
                enableInfiniteScroll
              />
            </div>

            <SidebarUpdateCallout rail={NAV} onExpand={expand} />

            {/* Onboarding guide — floats just above the account row. Hides itself in
                local (signed-out) mode. */}
            <div className={cn('shrink-0 px-2 pb-2 pt-1', STAYS_PUT, NOT_IN_RAIL)}>
              <SessionImportProgress />
              <SetupChecklist />
            </div>
          </div>

          {/* Account area */}
          <div className={cn('relative p-2', STAYS_PUT)}>
            <div aria-hidden className={cn('absolute inset-x-0 top-0 h-px bg-border', NOT_IN_RAIL)} />
            <div className={NOT_IN_RAIL}>
              <SidebarUsage />
            </div>
            {!mounted ? null : config?.mode === 'cloud' ? (
              <CloudAccountArea />
            ) : (
              <LocalAccountArea />
            )}
          </div>
        </div>

        {/* The hit area is wider than the line that shows on hover. */}
        <div
          onPointerDown={startDrag}
          className="group absolute right-0 top-0 bottom-0 z-20 w-1.5 cursor-col-resize touch-none select-none"
          aria-hidden
        >
          <div className="absolute right-0 top-0 bottom-0 w-px bg-transparent transition-colors duration-150 group-hover:bg-muted-foreground/60 group-active:bg-muted-foreground/70" />
        </div>
      </aside>
    </BeforeChange>
  );
}

/** Local (logged-out) mode: the "login connects your phone" entry point. */
function LocalAccountArea() {
  const router = useRouter();
  return (
    <div className="py-1">
      <div className="flex items-center gap-0.5">
        <div className={ACCOUNT_BUTTON}>
          <Button
            variant="subtle"
            className="w-full justify-start h-auto overflow-hidden py-1.5 text-xs"
            title="Connect account"
            onClick={() => router.push('/desktop-signin')}
          >
            <LogIn className="h-4 w-4 mr-2" />
            <span className="transition-opacity rail:opacity-0">Connect account</span>
          </Button>
        </div>
        <button
          type="button"
          title="Settings"
          aria-label="Settings"
          onClick={() => router.push('/dashboard/settings')}
          className="ml-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,opacity,visibility] hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground rail:invisible rail:opacity-0"
        >
          <Settings className="h-4 w-4" />
        </button>
      </div>
      <p className={cn('mt-1 px-3 text-[10px] text-muted-foreground/60', NOT_IN_RAIL)}>
        Sync sessions to your phone
      </p>
    </div>
  );
}

const ACCOUNT_NAME_KEY = 'vicoa.account-name';

/** The name last shown for this account; keyed by user id so a different
 *  account signing in never sees it. */
function readCachedAccountName(userId: string): string | null {
  try {
    const raw = localStorage.getItem(ACCOUNT_NAME_KEY);
    const cached = raw ? (JSON.parse(raw) as { userId?: unknown; name?: unknown }) : null;
    return cached?.userId === userId && typeof cached.name === 'string' && cached.name ? cached.name : null;
  } catch {
    return null;
  }
}

function writeCachedAccountName(userId: string, name: string | null): void {
  try {
    if (name) localStorage.setItem(ACCOUNT_NAME_KEY, JSON.stringify({ userId, name }));
    else localStorage.removeItem(ACCOUNT_NAME_KEY);
  } catch {
    // Storage full or unavailable: the row just shows the email until the profile loads.
  }
}

/** Cloud (logged-in) mode: the account (name, else email), its plan, and sign
 *  out via the Electron bridge. */
function CloudAccountArea() {
  const { billingSubscription } = useAgentDashboard();
  const [email, setEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  // The name to show until the profile loads: the last one shown for this
  // account, else the sign-in provider's. Without it the row would read the
  // email for a moment on every launch, then switch to the name.
  const [fallbackName, setFallbackName] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [reportIssueOpen, setReportIssueOpen] = useState(false);
  // The avatar and display name live in our backend, not in the Supabase
  // session, so they are fetched separately; until the avatar arrives (or when
  // there is none) `<PrincipalAvatar>` falls back to initials, then to the
  // person glyph this row used to render unconditionally.
  const { data: profile } = useSWR<AuthUser>('/api/supabase-user', (url: string) =>
    fetch(url).then((res) => (res.ok ? res.json() : null)),
  );

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    void supabase.auth.getSession().then(({ data: { session } }) => {
      if (cancelled) return;
      // Cloud mode always carries a validated Supabase session now (the gate
      // enforces it), so identity comes straight from the session.
      const id = session?.user?.id ?? null;
      const metadataName = session?.user?.user_metadata?.name;
      setEmail(session?.user?.email ?? null);
      setUserId(id);
      setFallbackName(
        (id && readCachedAccountName(id)) || (typeof metadataName === 'string' && metadataName) || null,
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (userId && profile) writeCachedAccountName(userId, profile.name || null);
  }, [userId, profile]);

  // The profile's name wins once it has loaded (null means the read failed).
  const name = profile ? profile.name || null : fallbackName;

  const principal = {
    type: 'user' as const,
    id: userId ?? profile?.id,
    name: name || email,
    avatarImageUri: profile?.avatarImageUri,
    emoji: profile?.avatarEmoji,
    updatedAt: profile?.updatedAt,
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      // Clear the renderer session first so the reloaded window is signed out
      // too. scope 'local' — signing out of the app must not revoke the user's
      // website/other-device sessions (the default scope is 'global').
      await signOutBrowser();
    } catch {
      // Best-effort; the shell-side sign-out is what flips the mode. A dead
      // session that survives here is cleaned up by DesktopAuthHandoff when its
      // key mint gets rejected.
    }
    const bridge = getDesktopAuthBridge();
    if (bridge) {
      try {
        const result = await bridge.signOut();
        if (result.ok) return; // shell restarts local-only and reloads
      } catch {
        // Fall through to re-enable the button.
      }
    }
    setSigningOut(false);
  };

  return (
    <>
    <div className="flex items-center gap-0.5">
    <div className={ACCOUNT_BUTTON}>
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) refreshBillingSubscriptionIfOlderThan(MENU_MAX_AGE_MS);
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title="Account"
          aria-label="Account menu"
          className="flex w-full items-center gap-2 overflow-hidden rounded px-3 py-1.5 text-left transition-colors hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
        >
          <span className="flex shrink-0">
            <PrincipalAvatar principal={principal} size="sm" className="size-4" />
          </span>
          <span className="flex-1 min-w-0 truncate text-xs text-muted-foreground transition-opacity rail:opacity-0" title={email ?? undefined}>
            {name || email || 'Signed in'}
          </span>
          {signingOut && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-56 font-mono text-xs">
        <div className="flex items-center gap-2.5 bg-muted/40 px-3 py-2">
          <PrincipalAvatar principal={principal} size="sm" />
          <div className="min-w-0">
            <div className="truncate text-foreground" title={name || email || undefined}>
              {name || email || 'Account'}
            </div>
            {name && email && (
              <div className="mt-0.5 truncate text-[11px] text-muted-foreground" title={email}>
                {email}
              </div>
            )}
          </div>
        </div>
        <AccountPlanItem subscription={billingSubscription} className="mx-1 mt-1" />
        <AccountMenuInvitations subscription={billingSubscription} itemClassName="gap-2 text-xs text-foreground/80" />
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className="cursor-pointer gap-2 text-xs text-foreground/80">
          <Link href="/dashboard/settings" className="flex w-full items-center gap-2">
            <Settings className="h-4 w-4" />
            <span>Settings</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem
          className="cursor-pointer gap-2 text-xs text-foreground/80"
          onSelect={() => setReportIssueOpen(true)}
        >
          <Flag className="h-4 w-4" />
          <span>Report an issue</span>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="cursor-pointer gap-2 text-xs text-foreground/80">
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
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="cursor-pointer gap-2 text-xs text-foreground/80"
          disabled={signingOut}
          onSelect={(e) => {
            e.preventDefault();
            void handleSignOut();
          }}
        >
          {signingOut ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
          <span>Sign out</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    </div>
    <div className={cn('ml-auto flex shrink-0 items-center gap-0.5', NOT_IN_RAIL)}>
    <SidebarPlanButton subscription={billingSubscription} className="mr-0.5" />
    {/* Quick settings shortcut beside the account row (parity with the web
        sidebar's gear); the account dropdown keeps its own Settings item. */}
    <Link
      href="/dashboard/settings"
      title="Settings"
      aria-label="Settings"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground"
    >
      <Settings className="h-4 w-4" />
    </Link>
    </div>
    </div>
    {/* Sibling of the menu, not a child: the dialog must outlive the dropdown
        unmounting on select. */}
    <ReportIssueDialog
      open={reportIssueOpen}
      onOpenChange={setReportIssueOpen}
      userEmail={email ?? undefined}
    />
    </>
  );
}
