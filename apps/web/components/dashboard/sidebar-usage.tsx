'use client';

import { useState } from 'react';

import { WindowBar } from '@/components/chat-usage-indicator';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { usageProviderLabel, type ProviderUsageGroup } from '@/lib/global-usage';
import { useGlobalUsage } from '@/lib/hooks/use-global-usage';
import { useSidebarNavItemShown } from '@/lib/sidebar-nav-pref';
import { cn } from '@/lib/utils';

/**
 * The sidebar's account-wide plan usage: one line above the account row with
 * each provider's tightest window (icon, meter, percent), and a popover with
 * every window and when it resets. It covers every online machine, so it
 * answers "how much Claude do I have left" without opening a session.
 *
 * Renders nothing until a provider reports limits (no machine online, no
 * agent signed in, an API-key setup with no plan), and nothing at all when
 * the row is switched off in Settings → Sidebar, in which case nothing is
 * fetched either. Meters and text are monochrome like the composer's usage
 * indicator; only the provider marks carry their own colours.
 */
export function SidebarUsage({ className }: { className?: string }) {
  const shown = useSidebarNavItemShown('usage');
  const { groups, fetching, refresh } = useGlobalUsage(shown === true);
  const [open, setOpen] = useState(false);

  if (!shown || groups.length === 0) return null;

  const summary = groups
    .map((g) => `${usageProviderLabel(g.provider)} ${Math.round(g.tightest)}%`)
    .join(', ');

  return (
    <div className={cn('shrink-0', className)}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) refresh();
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            title={`Usage: ${summary}`}
            aria-label={`Plan usage: ${summary}`}
            className="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-foreground/10"
          >
            {groups.map((group) => (
              <ProviderSummary key={group.provider} group={group} />
            ))}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="top"
          className="w-72 space-y-3 rounded-xl border-foreground/15 bg-menu p-3 font-mono text-xs shadow-xl"
        >
          <div className="flex items-baseline justify-between gap-2 text-muted-foreground/60">
            <span>Usage</span>
            {fetching && <span>Refreshing…</span>}
          </div>
          {groups.map((group) => (
            <ProviderDetail key={group.provider} group={group} />
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** Collapsed form: the provider's mark, a meter of its tightest window, the percent. */
function ProviderSummary({ group }: { group: ProviderUsageGroup }) {
  const pct = Math.max(0, Math.min(100, group.tightest));
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      <AgentTypeIcon agentTypeName={group.provider} size={12} whiteForOpenAI />
      <span className="h-1 min-w-2 max-w-12 flex-1 overflow-hidden rounded-full bg-foreground/10">
        <span className="block h-full rounded-full bg-muted-foreground" style={{ width: `${pct}%` }} />
      </span>
      <span className="shrink-0 tabular-nums">{Math.round(pct)}%</span>
    </span>
  );
}

/**
 * A provider's windows. When its machines are signed in to different
 * accounts, each account's windows are listed under the machines that report
 * them; one account needs no machine names.
 */
function ProviderDetail({ group }: { group: ProviderUsageGroup }) {
  const several = group.accounts.length > 1;
  return (
    <div className="space-y-2 border-t border-foreground/10 pt-3">
      <div className="flex items-center gap-1.5 text-foreground">
        <AgentTypeIcon agentTypeName={group.provider} size={12} whiteForOpenAI />
        <span>{usageProviderLabel(group.provider)}</span>
      </div>
      {group.accounts.map((account) => (
        <div key={account.machineNames.join('\n')} className="space-y-2">
          {several && (
            <div className="truncate text-muted-foreground/60" title={account.machineNames.join(', ')}>
              {account.machineNames.join(', ')}
            </div>
          )}
          {account.windows.map((w) => (
            <WindowBar key={w.id} window={w} />
          ))}
        </div>
      ))}
    </div>
  );
}
