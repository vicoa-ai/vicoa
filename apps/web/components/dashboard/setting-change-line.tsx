'use client';

import type { ReactNode } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';

import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { ModeIcon } from '@/components/dashboard/session-config-dropdown';
import { TextSwap } from '@/components/ui/swap';
import {
  AGENT_CATALOG_FALLBACK,
  agentById,
  customAgentLabel,
  effortLabel,
  modelName,
  permissionModeLabel,
  type CatalogAgent,
} from '@/lib/agent-catalog';
import { commandAgentId } from '@/lib/command-agent';
import type { RunSettings } from '@/lib/run-with';
import type { SettingChange } from '@/lib/setting-changes';
import { cn } from '@/lib/utils';

/** Where the names in the lines come from: the lists the session itself
 *  reports, else the catalog's for its agent. */
export interface SettingNames {
  agent: CatalogAgent | undefined;
  modes?: readonly { value: string; label: string }[];
}

export function settingNamesFor(agentIdOrName: string | undefined): SettingNames {
  return { agent: agentById(AGENT_CATALOG_FALLBACK, commandAgentId(null, agentIdOrName)) };
}

export interface ChangeText {
  /** Null when nobody said what it was before. */
  from: string | null;
  to: string;
}

function runParts(values: RunSettings, agent: CatalogAgent | undefined): { model?: string; effort?: string } {
  const named = values.model ? modelName(agent, values.model) : {};
  return values.effort ? { ...named, effort: effortLabel(values.effort, agent) } : named;
}

/** "Opus 5.6 High" to "Fable 5.2 Max"; the part that stays is left out. */
export function describeRunChange(
  { from, to }: SettingChange,
  agent: CatalogAgent | undefined,
): (ChangeText & { changes: 'model' | 'effort' }) | null {
  const before = runParts(from, agent);
  const after = runParts(to, agent);
  const effortChanged = after.effort !== undefined && after.effort !== before.effort;
  if (!after.model || after.model === before.model) {
    if (!effortChanged || !after.effort) return null;
    return before.effort
      ? { changes: 'effort', from: `Effort ${before.effort}`, to: after.effort }
      : { changes: 'effort', from: null, to: `Effort set to ${after.effort}` };
  }
  const withEffort = (model: string, effort: string | undefined) => (effortChanged && effort ? `${model} ${effort}` : model);
  const now = withEffort(after.model, after.effort);
  return before.model
    ? { changes: 'model', from: withEffort(before.model, before.effort), to: now }
    : { changes: 'model', from: null, to: `Switched to ${now}` };
}

export function describeRun(values: RunSettings, agent: CatalogAgent | undefined): string {
  const { model, effort } = runParts(values, agent);
  return [model, effort].filter(Boolean).join(' ');
}

function modeLabel(mode: string, { agent, modes }: SettingNames): string {
  return (
    modes?.find(({ value }) => value === mode)?.label ??
    agent?.modes?.find(({ id }) => id === mode)?.label ??
    permissionModeLabel(agent, mode)
  );
}

function Divider({ children }: { children: ReactNode }) {
  return (
    <div className="@container flex items-center gap-3 text-xs text-muted-foreground/75">
      <span className="h-px flex-1 bg-border dark:bg-foreground/10" />
      <span className="flex min-w-0 items-center gap-2">{children}</span>
      <span className="h-px flex-1 bg-border dark:bg-foreground/10" />
    </div>
  );
}

function To() {
  return <ArrowRight className="h-3 w-3 shrink-0" aria-label="to" />;
}

/** An effort or a permission mode: too small a change for a line of its own. */
function QuietChange({ icon, toIcon, text }: { icon?: ReactNode; toIcon?: ReactNode; text: ChangeText }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {text.from !== null && (
        <>
          {icon}
          <span className="min-w-0 truncate">{text.from}</span>
          <To />
        </>
      )}
      {text.from === null ? icon : toIcon}
      <span className="min-w-0 truncate text-muted-foreground">{text.to}</span>
    </span>
  );
}

function AgentMark({ agentId }: { agentId: string | null }) {
  return <AgentTypeIcon agentTypeName={agentId} size={12} whiteForOpenAI />;
}

function AgentRun({
  values,
  names,
  isNew = false,
  starting = false,
}: {
  values: RunSettings & { agent: string };
  names: (agent: string | undefined) => SettingNames;
  isNew?: boolean;
  starting?: boolean;
}) {
  const { agent } = names(values.agent);
  const run = describeRun(values, agent);
  return (
    <>
      <AgentMark agentId={values.agent} />
      <span className={cn('min-w-0 truncate', isNew && 'text-foreground', run && '@max-lg:hidden')}>
        {agent?.label ?? customAgentLabel(values.agent)}
      </span>
      {starting && <Loader2 className="h-3 w-3 shrink-0 animate-spin" />}
      {(starting || run) && (
        <span className={cn('min-w-0 truncate', isNew && '@max-lg:text-foreground')}>
          {isNew ? <TextSwap>{starting ? 'Starting' : run}</TextSwap> : run}
        </span>
      )}
    </>
  );
}

function AgentLine({
  from,
  to,
  names,
  starting,
}: {
  from: RunSettings;
  to: RunSettings & { agent: string };
  names: (agent: string | undefined) => SettingNames;
  starting: boolean;
}) {
  return (
    <Divider>
      {from.agent ? (
        <>
          <AgentRun values={{ ...from, agent: from.agent }} names={names} />
          <To />
        </>
      ) : (
        <span className="shrink-0">Switched to</span>
      )}
      <AgentRun values={to} names={names} isNew starting={starting} />
    </Divider>
  );
}

export function SettingChangeLines({
  change,
  agentIdOrName,
  names = settingNamesFor,
  starting = false,
}: {
  change: SettingChange;
  agentIdOrName: string | undefined;
  names?: (agentIdOrName: string | undefined) => SettingNames;
  starting?: boolean;
}) {
  const { from, to } = change;
  const own = names(agentIdOrName);
  const run = to.agent ? null : describeRunChange(change, own.agent);
  const modeIcon = (value: string) => <ModeIcon value={value} className="h-3 w-3 shrink-0" />;
  return (
    <div className="flex flex-col gap-2 font-mono">
      {to.agent && <AgentLine from={from} to={{ ...to, agent: to.agent }} names={names} starting={starting} />}
      {run?.changes === 'model' && (
        <Divider>
          <AgentMark agentId={own.agent?.id ?? agentIdOrName ?? null} />
          {run.from !== null && (
            <>
              <span className="min-w-0 truncate">{run.from}</span>
              <To />
            </>
          )}
          <span className="min-w-0 truncate text-foreground">{run.to}</span>
        </Divider>
      )}
      {(to.mode || run?.changes === 'effort') && (
        <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground/60">
          {to.mode && (
            <QuietChange
              icon={modeIcon(from.mode ?? to.mode)}
              toIcon={modeIcon(to.mode)}
              text={
                from.mode
                  ? { from: modeLabel(from.mode, own), to: modeLabel(to.mode, own) }
                  : { from: null, to: `Switched to ${modeLabel(to.mode, own)}` }
              }
            />
          )}
          {run?.changes === 'effort' && <QuietChange text={run} />}
        </div>
      )}
    </div>
  );
}
