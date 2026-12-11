'use client';

import { RotateCw } from 'lucide-react';

import { Switch } from '@/components/ui/switch';
import { UsageAccounts } from '@/components/usage/usage-cards';
import { useGlobalUsage } from '@/lib/contexts/global-usage-context';
import { sidebarWindowKeys, toggleSidebarWindow } from '@/lib/global-usage';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { setSidebarNavItemHidden, useSidebarNavItemShown } from '@/lib/sidebar-nav-pref';
import { useUsagePrefs } from '@/lib/usage-prefs';
import { cn } from '@/lib/utils';

/** Settings → Usage, the one place to choose which windows the sidebar line shows. */
export function UsageSettingsSection() {
  const { groups, fetching, refresh } = useGlobalUsage(true);
  const { sidebarWindows, saveSidebarWindows, percentMode, setPercentMode } = useUsagePrefs();
  const inSidebar = useSidebarNavItemShown('usage');
  const now = useNow();

  return (
    <section>
      <h1 className="text-2xl font-light tracking-tight text-foreground">Usage</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Plan limits of Claude Code, Codex and Copilot on your online machines. Tick a limit to show it
        in the sidebar.
      </p>

      <SettingSwitch
        id="usage-in-sidebar"
        title="Show in the sidebar"
        description="A line above your account with the limits you ticked."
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

      <div className="mt-8 mb-3 flex items-center gap-2">
        <h2 className="flex-1 text-sm text-foreground/90">Limits</h2>
        <button
          type="button"
          onClick={refresh}
          disabled={fetching}
          aria-label="Refresh usage"
          title="Refresh"
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:cursor-not-allowed"
        >
          <RotateCw className={cn('h-3.5 w-3.5', fetching && 'animate-spin')} />
        </button>
      </div>

      {groups.length > 0 ? (
        <UsageAccounts
          groups={groups}
          now={now}
          percentMode={percentMode}
          choice={{
            keys: sidebarWindowKeys(sidebarWindows, groups),
            onToggle: (key) => saveSidebarWindows(toggleSidebarWindow(sidebarWindows, groups, key)),
          }}
          variant="page"
        />
      ) : (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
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
