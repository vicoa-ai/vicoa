'use client';

import { RotateCw } from 'lucide-react';

import { SidebarUsagePreview } from '@/components/dashboard/sidebar-usage';
import { Collapse } from '@/components/ui/collapse';
import { Switch } from '@/components/ui/switch';
import { UsageAccounts } from '@/components/usage/usage-cards';
import { useGlobalUsage } from '@/lib/contexts/global-usage-context';
import { sidebarLine, sidebarWindowKeys, toggleSidebarWindow } from '@/lib/global-usage';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { setSidebarNavItemHidden, useSidebarNavItemShown } from '@/lib/sidebar-nav-pref';
import { useUsagePrefs } from '@/lib/usage-prefs';
import { cn } from '@/lib/utils';

/** Settings → Usage, the one place to choose which windows the sidebar line shows. */
export function UsageSettingsSection() {
  const { groups, waiting, fetching, refresh } = useGlobalUsage(true);
  const { sidebarWindows, saveSidebarWindows, percentMode, setPercentMode } = useUsagePrefs();
  const inSidebar = useSidebarNavItemShown('usage');
  const now = useNow();
  const ticked = sidebarWindowKeys(sidebarWindows, groups);
  // Until the switch has been read, the limits wait: they would otherwise open
  // or fold on page load.
  const showLimits = groups.length > 0 && inSidebar !== null;
  const choosing = inSidebar === true;

  return (
    <section>
      <h1 className="text-2xl font-light tracking-tight text-foreground">Usage</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Plan limits of Claude Code, Codex and Copilot on your online machines.
      </p>

      <SettingSwitch
        id="usage-in-sidebar"
        title="Show in the sidebar"
        description="A line of plan usage above your account."
        checked={inSidebar !== false}
        onChange={(on) => setSidebarNavItemHidden('usage', !on)}
      />
      <SettingSwitch
        id="usage-show-left"
        title="Show what's left"
        description="Percentages count down to each limit instead of up."
        checked={percentMode === 'left'}
        onChange={(on) => setPercentMode(on ? 'left' : 'used')}
      />

      <div className="mt-8 flex items-center gap-2">
        <h2 className="shrink-0 text-sm text-foreground/90">Limits</h2>
        <div className="min-w-0 flex-1">
          {showLimits && (
            <Collapse open={choosing} axis="x">
              <p className="whitespace-nowrap text-xs text-muted-foreground">Ticked limits show in the sidebar.</p>
            </Collapse>
          )}
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={fetching}
          aria-label="Refresh usage"
          title="Refresh"
          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:cursor-not-allowed"
        >
          <RotateCw className={cn('h-3.5 w-3.5', fetching && 'animate-spin')} />
        </button>
      </div>

      {showLimits && (
        <>
          {/* Stays in view, so that a tick further down still has a visible result. */}
          <Collapse open={choosing} className="sticky top-0 z-10 bg-background">
            <div className="pt-3">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-3 py-2.5">
                <span className="text-xs text-muted-foreground">Sidebar preview</span>
                <SidebarUsagePreview
                  line={sidebarLine(groups, ticked)}
                  chosen={sidebarWindows}
                  percentMode={percentMode}
                  waiting={waiting}
                />
              </div>
            </div>
          </Collapse>
          <div className="pt-3">
            <UsageAccounts
              groups={groups}
              now={now}
              percentMode={percentMode}
              choice={{
                keys: ticked,
                onToggle: (key) => saveSidebarWindows(toggleSidebarWindow(sidebarWindows, groups, key)),
                open: choosing,
              }}
              variant="page"
            />
          </div>
        </>
      )}
      {groups.length === 0 && (
        <p className="mt-3 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          {fetching
            ? 'Checking your machines…'
            : 'No plan limits to show. They appear once a machine signed in to Claude Code, Codex or Copilot is online.'}
        </p>
      )}
    </section>
  );
}

function SettingSwitch({
  id,
  title,
  description,
  checked,
  onChange,
}: {
  id: string;
  title: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      htmlFor={id}
      className="mt-4 flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-3 py-2.5 hover:bg-accent/40"
    >
      <span className="min-w-0">
        <span className="block text-sm text-foreground">{title}</span>
        <span className="block text-xs text-muted-foreground">{description}</span>
      </span>
      <Switch id={id} checked={checked} onCheckedChange={onChange} className="mt-0.5 shrink-0" />
    </label>
  );
}
