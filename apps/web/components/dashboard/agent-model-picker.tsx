'use client';

import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Ban, Bot, Check, ChevronDown, ChevronRight, Loader2, Plus, Search, X } from 'lucide-react';

import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { CollapseOf } from '@/components/ui/collapse';
import { StateIcon } from '@/components/ui/icon-swap';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { ScrollRow } from '@/components/ui/scroll-row';
import { ContentSwap, TextSwap } from '@/components/ui/swap';
import { TabIndicator } from '@/components/ui/tab-indicator';
import { modelSublabel, type ChipDropdownControl } from '@/components/dashboard/session-config-dropdown';
import { groupAgentsByOwner } from '@/lib/agent-owners';
import { customAgentLabel, isDeferModelId, type PickerAgent, type PickerModel } from '@/lib/agent-catalog';
import type { AgentProfile, TeamSummary } from '@/lib/backend-api';
import { isImeComposing } from '@/lib/ime';
import { keepMovedFocus } from '@/lib/menu-focus';
import { agentPrincipal, agentProfileBlockedReason } from '@/lib/use-agent-profiles';
import { cn } from '@/lib/utils';

/** What was not picked is left out. */
export interface RunPick {
  agentId: string;
  model?: string;
  effort?: string;
}

export interface AgentModelPickerControl extends ChipDropdownControl {
  startAt: 'models' | 'efforts';
}

export interface AgentModelPickerProps {
  /** Need not be one of `agents`. */
  current: PickerAgent;
  agents: readonly PickerAgent[];
  onPick: (pick: RunPick) => void;
  missingAgents?: readonly { id: string; label: string }[];
  onSetUpAgent?: (agentId: string) => void;
  savedAgents?: {
    profiles: AgentProfile[];
    /** Undefined until a team agent is listed. */
    teams: TeamSummary[] | undefined;
    selected: AgentProfile | null;
    machine: { metadata?: Record<string, unknown> | null } | null | undefined;
    onPick: (profile: AgentProfile | null) => void;
    /** It runs on what it was saved with: picking an agent or a model leaves it. */
    keepsOwnRun?: boolean;
  };
  /** The current agent can't start here; says why. */
  warning?: string | null;
  /** Waiting for the session to confirm a pick. */
  busy?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  side?: 'top' | 'bottom';
  /** Opens at the end of this box, for a chip whose start moves with its label. */
  endOf?: HTMLElement | null;
  control?: AgentModelPickerControl;
}

type Zone = 'agents' | 'search' | 'models' | 'efforts';

const CHIP = 'flex h-6 min-w-0 max-w-80 shrink items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground';
const HOVER = 'hover:bg-foreground/[0.06] dark:hover:bg-foreground/10';
const FOCUS = 'outline-none focus-visible:bg-foreground/[0.06] dark:focus-visible:bg-foreground/10';
const LINE = 'border-foreground/[0.07]';
const LIST_LABEL = 'sticky -top-1 z-10 -mt-1 truncate bg-menu px-2.5 pb-1 pt-3 text-[11px] text-muted-foreground/60';
const ICON_BUTTON = cn('grid h-7 w-[26px] shrink-0 cursor-pointer place-items-center rounded-sm', HOVER, FOCUS);

const HEADER: readonly Zone[] = ['agents', 'search'];
const ZONES: readonly string[] = ['agents', 'search', 'models', 'efforts'];
const LIST_NAMES = { missing: 'Not installed', saved: 'Your agents' } as const;

function isZone(value: string | undefined): value is Zone {
  return value !== undefined && ZONES.includes(value);
}

function Row({
  label,
  detail,
  leading,
  trailing,
  selected,
  tabStop = selected,
  disabled = false,
  onClick,
}: {
  label: string;
  detail?: string | null;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** Leave out for a row that does something other than pick. */
  selected?: boolean;
  tabStop?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role={selected === undefined ? undefined : 'radio'}
      aria-checked={selected}
      tabIndex={tabStop ? 0 : -1}
      title={detail ? `${label}, ${detail}` : label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex min-h-7 w-full scroll-my-8 cursor-pointer select-none items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs',
        'disabled:cursor-not-allowed disabled:opacity-60',
        HOVER,
        FOCUS,
      )}
    >
      {leading}
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
        <span className="max-w-full shrink-0 truncate">{label}</span>
        {detail && <span className="min-w-0 truncate text-[10px] text-muted-foreground/60">{detail}</span>}
      </span>
      {trailing ?? (selected && <Check className="h-3.5 w-3.5 shrink-0" />)}
    </button>
  );
}

function AgentMark({ agentId, size = 12 }: { agentId: string; size?: number }) {
  return <AgentTypeIcon agentTypeName={agentId} size={size} whiteForOpenAI />;
}

/** Alone in a button, where being off centre shows. The browser spaces a small
 *  emoji differently on each kind of screen, so it is drawn large and scaled. */
function SavedAgentIcon({ profile }: { profile: AgentProfile }) {
  const principal = agentPrincipal(profile);
  if (!profile.emoji) return <PrincipalAvatar principal={principal} size="xs" />;
  return (
    <span className="flex size-4 items-center justify-center">
      <PrincipalAvatar principal={principal} size="md" className="scale-50 will-change-transform" />
    </span>
  );
}

function runningModelLabel(agent: PickerAgent): string {
  if (!agent.model || isDeferModelId(agent.model)) return agent.label;
  return agent.models.find((model) => model.id === agent.model)?.label ?? agent.model;
}

function ChipContent({
  current,
  saved,
  warning,
  busy,
  swaps,
}: Pick<AgentModelPickerProps, 'current' | 'warning' | 'busy'> & {
  saved: AgentProfile | null;
  /** Off until the picker has been used: before that, a new label is the page loading. */
  swaps: boolean;
}) {
  const Label = swaps ? TextSwap : Fragment;
  const model = runningModelLabel(current);
  const effort = current.effort ? current.efforts.find(({ id }) => id === current.effort)?.label : undefined;
  return (
    <>
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
      ) : saved ? (
        <PrincipalAvatar principal={agentPrincipal(saved)} size="xs" plain />
      ) : (
        <AgentMark agentId={current.id} />
      )}
      {saved && <span className="min-w-0 shrink truncate">{saved.name}</span>}
      <span className={cn('min-w-0 truncate', saved && 'text-muted-foreground/65')}>
        <Label>{model}</Label>
      </span>
      {effort && (
        <span className="shrink-0 text-muted-foreground/65">
          <Label>{effort}</Label>
        </span>
      )}
      {warning && <span title={warning} className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />}
    </>
  );
}

interface Hit {
  agent: PickerAgent;
  model: PickerModel;
}

function searchModels(agents: readonly PickerAgent[], query: string): Hit[] {
  return agents.flatMap((agent) =>
    agent.models
      .filter((model) => `${agent.label} ${model.label} ${model.id}`.toLowerCase().includes(query))
      .map((model) => ({ agent, model })),
  );
}

function zoneElement(root: HTMLElement | null, zone: Zone): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`[data-zone="${zone}"]`) ?? null;
}

function buttonsIn(zone: HTMLElement): HTMLButtonElement[] {
  return [...zone.querySelectorAll<HTMLButtonElement>('button:not([aria-hidden])')].filter((button) => !button.disabled);
}

function focusFirstZone(root: HTMLElement | null, zones: readonly Zone[]): void {
  for (const name of zones) {
    const zone = zoneElement(root, name);
    if (!zone) continue;
    const choice =
      zone.querySelector<HTMLElement>('input') ??
      zone.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled), [aria-selected="true"]') ??
      buttonsIn(zone)[0];
    if (!choice) continue;
    choice.focus();
    return;
  }
}

export function AgentModelPicker(props: AgentModelPickerProps) {
  const { current, savedAgents, warning, busy, disabled, readOnly, endOf, control } = props;
  const [ownOpen, setOwnOpen] = useState(false);
  const open = control?.open ?? ownOpen;
  // A new panel each time it opens, rather than the last search again.
  const [panel, setPanel] = useState({ open, key: 0 });
  if (panel.open !== open) setPanel({ open, key: open ? panel.key + 1 : panel.key });
  const chip = <ChipContent current={current} saved={savedAgents?.selected ?? null} warning={warning} busy={busy} swaps={panel.key > 0} />;
  if (readOnly) {
    return (
      <span title="Agent, model and effort (set by the session's owner)" className={cn(CHIP, 'cursor-default')}>
        {chip}
      </span>
    );
  }
  const setOpen = control?.onOpenChange ?? setOwnOpen;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {endOf && <PopoverAnchor virtualRef={{ current: endOf }} />}
      <PopoverTrigger asChild>
        <button
          type="button"
          title="Agent, model and effort"
          disabled={disabled}
          className={cn(
            CHIP,
            HOVER,
            'cursor-pointer transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-foreground/[0.06] data-[state=open]:text-foreground dark:data-[state=open]:bg-foreground/10',
          )}
        >
          {chip}
          <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
        </button>
      </PopoverTrigger>
      <PickerPanel key={panel.key} {...props} close={() => setOpen(false)} />
    </Popover>
  );
}

function PickerPanel({
  current,
  agents,
  onPick,
  missingAgents = [],
  onSetUpAgent,
  savedAgents,
  side = 'top',
  endOf,
  control,
  close,
}: AgentModelPickerProps & { close: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const focusAfterRender = useRef<Zone[] | null>(null);
  const saved = savedAgents?.selected ?? null;
  const onSavedRun = saved !== null && savedAgents?.keepsOwnRun === true;
  const [openedList, setList] = useState<'missing' | 'saved' | null>(null);
  /** What the body lists instead of models. */
  const list = openedList ?? (onSavedRun ? 'saved' : null);
  /** null: the search field is closed. */
  const [search, setSearch] = useState<string | null>(null);
  const query = search?.trim().toLowerCase() ?? '';

  useLayoutEffect(() => {
    if (!focusAfterRender.current) return;
    focusFirstZone(rootRef.current, focusAfterRender.current);
    focusAfterRender.current = null;
  });

  const openSearch = () => {
    // Now, not on the next render: the key that opened it is typed into it.
    flushSync(() => {
      setList(null);
      setSearch('');
    });
    focusFirstZone(rootRef.current, ['search']);
  };
  const closeSearch = () => {
    setSearch(null);
    focusAfterRender.current = ['models'];
  };
  const pickModel = (agentId: string, model: string) => {
    onPick({ agentId, model });
    if (search === null) return;
    closeSearch();
  };

  const others = agents.filter((agent) => agent.id !== current.id);
  const hits = query ? searchModels([current, ...others], query) : [];
  const missingHits = query ? missingAgents.filter(({ label }) => label.toLowerCase().includes(query)) : [];
  const savedProfiles = savedAgents?.profiles ?? [];
  const savedHits = query ? savedProfiles.filter(({ name }) => name.toLowerCase().includes(query)) : [];
  const searchLabel = savedProfiles.length > 0 ? 'Search agents and models' : 'Search models';
  const showsEfforts = !query && !list && current.efforts.length > 0;
  const view = query ? 'search' : (list ?? current.id);
  const shownTab = list === 'missing' ? 'add' : onSavedRun ? '' : current.id;

  const pickSaved = (profile: AgentProfile | null) => {
    savedAgents?.onPick(profile);
    setSearch(null);
    setList(null);
    focusAfterRender.current = ['models'];
  };
  const savedRow = (profile: AgentProfile, tabStop?: boolean) => {
    const blocked = agentProfileBlockedReason(profile, savedAgents?.machine);
    const runsOn = agents.find(({ id }) => id === profile.agent)?.label ?? customAgentLabel(profile.agent);
    return (
      <Row
        key={profile.id}
        label={profile.name}
        detail={blocked ? 'Update required' : runsOn}
        disabled={!!blocked}
        leading={<PrincipalAvatar principal={agentPrincipal(profile)} size="xs" plain />}
        selected={profile.id === saved?.id}
        tabStop={tabStop}
        onClick={() => pickSaved(profile)}
      />
    );
  };

  const setUpRow = (agent: { id: string; label: string }, detail?: string) => (
    <Row
      key={agent.id}
      label={agent.label}
      detail={detail}
      leading={<AgentMark agentId={agent.id} />}
      trailing={<ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/50" />}
      tabStop
      onClick={() => {
        close();
        onSetUpAgent?.(agent.id);
      }}
    />
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { target, key } = event;
    if (isImeComposing(event) || !(target instanceof HTMLElement)) return;
    const typing = target instanceof HTMLInputElement;
    if (key === 'Enter' && typing) {
      event.preventDefault();
      const firstSaved = savedHits.find((profile) => !agentProfileBlockedReason(profile, savedAgents?.machine));
      if (firstSaved) savedAgents?.onPick(firstSaved);
      else if (hits[0]) onPick({ agentId: hits[0].agent.id, model: hits[0].model.id });
      close();
      return;
    }
    if (!typing && key.length === 1 && key !== ' ' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (search === null) openSearch();
      else focusFirstZone(rootRef.current, ['search']);
      return;
    }
    const zoneNode = target.closest<HTMLElement>('[data-zone]');
    const zone = zoneNode?.dataset.zone;
    if (!zoneNode || !isZone(zone)) return;
    const sideways = key === 'ArrowLeft' || key === 'ArrowRight';
    if ((!sideways && key !== 'ArrowUp' && key !== 'ArrowDown') || (typing && sideways)) return;
    event.preventDefault();
    if (sideways && zone !== 'agents') {
      if (key === 'ArrowRight' && zone === 'models') focusFirstZone(rootRef.current, ['efforts']);
      if (key === 'ArrowLeft' && zone === 'efforts') focusFirstZone(rootRef.current, ['models']);
      return;
    }
    const back = key === 'ArrowLeft' || key === 'ArrowUp';
    const buttons = buttonsIn(zoneNode);
    const at = buttons.findIndex((button) => button === target);
    const isRow = zone === 'agents' || zone === 'search';
    const next = isRow && !sideways ? undefined : buttons[at + (back ? -1 : 1)];
    if (next) next.focus();
    else if (!sideways && isRow !== back) focusFirstZone(rootRef.current, back ? HEADER : ['models']);
  };

  return (
    <PopoverContent
      ref={rootRef}
      align={endOf ? 'end' : 'start'}
      side={side}
      collisionPadding={8}
      aria-label="Agent, model and effort"
      onKeyDown={onKeyDown}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        focusFirstZone(rootRef.current, control?.startAt === 'efforts' ? ['efforts', 'models'] : ['models']);
      }}
      onCloseAutoFocus={control?.onCloseAutoFocus ?? keepMovedFocus}
      onEscapeKeyDown={(event) => {
        if (search === null) return;
        event.preventDefault();
        closeSearch();
      }}
      className="flex max-h-(--radix-popover-content-available-height) w-[322px] max-w-[calc(100vw-1rem)] flex-col overflow-hidden bg-menu p-0 font-mono text-xs text-menu-foreground"
    >
      <div className={cn('h-[37px] shrink-0 border-b', LINE)}>
        <ContentSwap value={search === null ? 'agents' : 'search'} className="h-full">
          {search === null ? (
            <div data-zone="agents" className="flex h-full items-center gap-1 px-1">
              <ScrollRow role="tablist" aria-label="Agent" value={shownTab} className="flex-1">
                <TabIndicator
                  value={shownTab}
                  className="inset-y-0 rounded-sm bg-foreground/[0.08] dark:bg-foreground/10"
                />
                {agents.map((agent) => {
                  const selected = agent.id === shownTab;
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-label={agent.label}
                      title={agent.label}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => {
                        setList(null);
                        onPick({ agentId: agent.id });
                      }}
                      className={cn(ICON_BUTTON, !selected && 'opacity-70 hover:opacity-100')}
                    >
                      <AgentMark agentId={agent.id} size={14} />
                    </button>
                  );
                })}
                {missingAgents.length > 0 && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={list === 'missing'}
                    aria-label="Add an agent"
                    title="Add an agent"
                    tabIndex={list === 'missing' ? 0 : -1}
                    onClick={() => setList('missing')}
                    className={cn(ICON_BUTTON, list !== 'missing' && 'opacity-70 hover:opacity-100')}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                )}
              </ScrollRow>
              {savedProfiles.length > 0 && (
                <button
                  type="button"
                  aria-label={saved ? `Your agents: ${saved.name}` : 'Your agents'}
                  title={saved?.name ?? 'Your agents'}
                  aria-pressed={list === 'saved'}
                  onClick={() => setList(list === 'saved' ? null : 'saved')}
                  className={cn(
                    ICON_BUTTON,
                    'transition-colors',
                    list === 'saved' || saved ? 'bg-foreground/[0.08] dark:bg-foreground/10' : 'opacity-70 hover:opacity-100',
                  )}
                >
                  <StateIcon state={saved?.id ?? 'none'}>
                    {saved ? <SavedAgentIcon profile={saved} /> : <Bot className="h-3.5 w-3.5" />}
                  </StateIcon>
                </button>
              )}
              <button
                type="button"
                aria-label={searchLabel}
                title={searchLabel}
                onClick={openSearch}
                className={cn(ICON_BUTTON, 'opacity-70 hover:opacity-100')}
              >
                <Search className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div data-zone="search" className="flex h-full items-center gap-2 pl-3 pr-1">
              <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={searchLabel}
                aria-label={searchLabel}
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/50"
              />
              <button
                type="button"
                aria-label="Close search"
                title="Close search"
                onClick={closeSearch}
                className={cn(ICON_BUTTON, 'opacity-70 hover:opacity-100')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </ContentSwap>
      </div>

      <div className="flex h-[260px] min-h-0 shrink">
        <div className="min-w-0 flex-1">
          <ContentSwap value={view} className="h-full">
            <div
              data-zone="models"
              role={list === 'missing' ? 'group' : 'radiogroup'}
              aria-label={query ? searchLabel : list ? LIST_NAMES[list] : current.label}
              className="h-full overflow-y-auto p-1 custom-scrollbar"
            >
              {query ? (
                <>
                  {savedHits.map((profile, index) => savedRow(profile, index === 0))}
                  {hits.map(({ agent, model }, index) => (
                    <Row
                      key={`${agent.id}/${model.id}`}
                      label={model.label}
                      detail={modelSublabel(model) ?? agent.label}
                      leading={<AgentMark agentId={agent.id} />}
                      selected={!onSavedRun && agent.id === current.id && model.id === current.model}
                      tabStop={index === 0 && savedHits.length === 0}
                      onClick={() => pickModel(agent.id, model.id)}
                    />
                  ))}
                  {missingHits.map((agent) => setUpRow(agent, 'Not installed'))}
                  {savedHits.length + hits.length + missingHits.length === 0 && (
                    <div className="px-3 py-6 text-center text-muted-foreground/60">
                      {savedProfiles.length > 0 ? 'Nothing matches' : 'No models match'}
                    </div>
                  )}
                </>
              ) : list === 'missing' ? (
                <>
                  <div className={LIST_LABEL}>{LIST_NAMES.missing}</div>
                  {missingAgents.map((agent) => setUpRow(agent))}
                </>
              ) : list === 'saved' ? (
                groupAgentsByOwner(savedProfiles, savedAgents?.teams).map((group, index) => (
                  <Fragment key={group.key}>
                    <div className={LIST_LABEL}>{group.label ?? LIST_NAMES.saved}</div>
                    {index === 0 && (
                      <Row
                        label="None"
                        leading={<Ban className="h-3 w-3 shrink-0 text-muted-foreground/60" />}
                        selected={saved === null}
                        onClick={() => pickSaved(null)}
                      />
                    )}
                    {group.profiles.map((profile) => savedRow(profile))}
                  </Fragment>
                ))
              ) : (
                <>
                  <div className={LIST_LABEL}>{current.label}</div>
                  {current.models.map((model) => (
                    <Row
                      key={model.id}
                      label={model.label}
                      detail={modelSublabel(model)}
                      selected={model.id === current.model}
                      onClick={() => pickModel(current.id, model.id)}
                    />
                  ))}
                  {current.models.length === 0 && (
                    <div className="px-2.5 py-1.5 text-muted-foreground/60">Picks its own model</div>
                  )}
                </>
              )}
            </div>
          </ContentSwap>
        </div>
        <CollapseOf value={showsEfforts ? current : null} axis="x" className="h-full shrink-0">
          {(agent) => (
            <div
              data-zone={showsEfforts ? 'efforts' : undefined}
              role="radiogroup"
              aria-label="Effort"
              className={cn('h-full w-[130px] overflow-y-auto border-l p-1 custom-scrollbar', LINE)}
            >
              <div className={LIST_LABEL}>Effort</div>
              {agent.efforts.map((effort) => (
                <Row
                  key={effort.id || 'default'}
                  label={effort.label}
                  selected={effort.id === agent.effort}
                  onClick={() =>
                    onPick({
                      agentId: agent.id,
                      ...(effort.modelId ? { model: effort.modelId } : { effort: effort.id }),
                    })
                  }
                />
              ))}
            </div>
          )}
        </CollapseOf>
      </div>
    </PopoverContent>
  );
}
