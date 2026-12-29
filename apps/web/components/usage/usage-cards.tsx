'use client';

import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { UsageBar } from '@/components/usage/usage-bar';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapse } from '@/components/ui/collapse';
import { RollingNumber } from '@/components/ui/rolling-number';
import type { SessionUsageWindow } from '@/lib/backend-api';
import {
  percentFor,
  usageProviderLabel,
  usageWindowKey,
  type ProviderUsageGroup,
  type UsageAccount,
  type UsagePercentMode,
} from '@/lib/global-usage';
import { formatReset } from '@/lib/usage-view';
import { cn } from '@/lib/utils';

/** Ticking windows for the sidebar line; without it the cards only read. */
export interface SidebarChoice {
  /** The windows on the line, as `usageWindowKey`s. */
  keys: ReadonlySet<string>;
  onToggle: (key: string) => void;
  /** False while the line is switched off: the ticks fold away and the cards only read. */
  open: boolean;
}

export interface UsageAccountsProps {
  groups: readonly ProviderUsageGroup[];
  now: number;
  percentMode: UsagePercentMode;
  choice?: SidebarChoice;
  /** `popover`: accounts ruled apart inside the popover. `page`: bordered cards in a grid. */
  variant: 'popover' | 'page';
}

/** Every provider's accounts, one card each. */
export function UsageAccounts({ groups, now, percentMode, choice, variant }: UsageAccountsProps) {
  const cards = groups.flatMap((group) =>
    group.accounts.map((account) => ({ group, account, key: `${group.provider}:${account.machineIds.join(',')}` })),
  );
  return (
    <div className={cn(variant === 'page' ? 'grid gap-3 md:grid-cols-2' : 'divide-y divide-foreground/10')}>
      {cards.map(({ group, account, key }) => (
        <UsageAccountCard
          key={key}
          provider={group.provider}
          account={account}
          // Machines say which account is which only when there are several.
          showMachines={group.accounts.length > 1}
          now={now}
          percentMode={percentMode}
          choice={choice}
          variant={variant}
        />
      ))}
    </div>
  );
}

function UsageAccountCard({
  provider,
  account,
  showMachines,
  now,
  percentMode,
  choice,
  variant,
}: {
  provider: string;
  account: UsageAccount;
  showMachines: boolean;
  now: number;
  percentMode: UsagePercentMode;
  choice?: SidebarChoice;
  variant: 'popover' | 'page';
}) {
  const machines = account.machineNames.join(', ');
  return (
    <div
      className={cn(
        'space-y-3',
        variant === 'page' ? 'rounded-lg border border-border px-4 py-3.5' : 'px-4 py-3.5',
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center gap-2">
          <AgentTypeIcon agentTypeName={provider} size={14} whiteForOpenAI />
          <span className="text-sm text-foreground">{usageProviderLabel(provider)}</span>
          {account.plan && (
            <span className="rounded bg-foreground/[0.07] px-1.5 py-px text-[11px] text-muted-foreground">
              {account.plan}
            </span>
          )}
        </div>
        {(account.label || showMachines) && (
          <div className="truncate pl-[22px] text-[11px] text-muted-foreground/70" title={machines}>
            {account.label}
            {account.label && showMachines && ' · '}
            {showMachines && machines}
          </div>
        )}
      </div>
      <div className={choice ? '-my-1.5' : 'space-y-3'}>
        {account.windows.map((window) => {
          const figures = <UsageWindowFigures key={window.id} window={window} now={now} percentMode={percentMode} />;
          if (!choice) return figures;
          const key = usageWindowKey(provider, window.id);
          return (
            <label
              key={window.id}
              className={cn(
                '-mx-2 flex rounded-md px-2 py-1.5 transition-colors',
                choice.open && 'cursor-pointer hover:bg-accent/40',
              )}
            >
              <Collapse open={choice.open} axis="x" className="shrink-0">
                <div className="pr-2.5">
                  <Checkbox
                    checked={choice.keys.has(key)}
                    onChange={() => choice.onToggle(key)}
                    aria-label={`Show ${usageProviderLabel(provider)} ${window.label} in the sidebar`}
                  />
                </div>
              </Collapse>
              {figures}
            </label>
          );
        })}
      </div>
    </div>
  );
}

function UsageWindowFigures({
  window,
  now,
  percentMode,
}: {
  window: SessionUsageWindow;
  now: number;
  percentMode: UsagePercentMode;
}) {
  const pct = percentFor(window.used_pct, percentMode);
  const reset = formatReset(window.resets_at, now);
  return (
    <div className="min-w-0 flex-1 space-y-1.5">
      <div className="flex items-baseline gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate text-foreground/90">{window.label}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          <RollingNumber value={Math.round(pct)} suffix="%" /> {percentMode}
        </span>
      </div>
      <UsageBar pct={pct} className="h-1.5 w-full" />
      {reset && <div className="truncate text-[11px] text-muted-foreground/70">{reset}</div>}
    </div>
  );
}
