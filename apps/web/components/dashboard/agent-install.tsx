'use client';

import { Fragment, useState, type ReactNode } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { formatFileSize } from '@/components/chat-attachments';
import { CopyCommand } from '@/components/copy-command';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { Button } from '@/components/ui/button';
import { Collapse } from '@/components/ui/collapse';
import { installFailureText, type AgentInstallProgress } from '@/lib/agent-install-rpc';
import type { MachineSummary } from '@/lib/backend-api';
import { PLAN_CHOICES, installStepFor, type InstallOs } from '@/lib/desktop-agent-install';
import { useAgentInstall, type AgentInstallState } from '@/lib/hooks/use-agent-install';
import { openExternalUrl } from '@/lib/open-external';
import { cn } from '@/lib/utils';

/** Render `code` spans in an otherwise plain sentence. */
function withInlineCode(text: string): ReactNode {
  return text.split('`').map((part, i) =>
    i % 2 === 1 ? (
      <code key={i} className="rounded bg-foreground/[0.06] px-1 py-px font-mono text-[10.5px] text-muted-foreground">
        {part}
      </code>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

/**
 * How to install one agent on one OS: where to run it, the command with a copy
 * button, the setup guide, and what comes after (sign in).
 */
export function AgentInstallSteps({
  agentId,
  os,
  besideInstallButton = false,
}: {
  agentId: string;
  os: InstallOs;
  besideInstallButton?: boolean;
}) {
  const step = installStepFor(agentId, os);
  if (!step) return null;
  const hints = [
    step.requires ? `Needs ${step.requires} installed first.` : null,
    step.signIn,
  ].filter((hint): hint is string => !!hint);

  return (
    <div className="space-y-2">
      {step.command ? (
        <>
          <p className="text-[11px] text-muted-foreground">
            {besideInstallButton
              ? `You can install by clicking on the Install button, or install manually by running this command in ${step.shell}:`
              : `Run this in ${step.shell}.`}
          </p>
          <CopyCommand command={step.command} />
        </>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          There&apos;s no one-line installer for Windows. Follow the setup guide.
        </p>
      )}
      <button
        type="button"
        onClick={() => openExternalUrl(step.docsUrl)}
        className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
      >
        Setup guide
        <ExternalLink className="h-3 w-3" />
      </button>
      {hints.map((hint) => (
        <p key={hint} className="text-[11px] text-muted-foreground/60">
          {withInlineCode(hint)}
        </p>
      ))}
    </div>
  );
}

function Radio({ on }: { on: boolean }) {
  return (
    <span
      className={cn(
        'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-colors',
        on ? 'border-primary' : 'border-muted-foreground/40',
      )}
    >
      {on && <span className="motion-pop-in h-1.5 w-1.5 rounded-full bg-primary" />}
    </span>
  );
}

interface ChoiceAgent {
  id: string;
  label: string;
}

/** One row of the list: the plan-led three carry a plan line, the rest don't. */
interface ChoiceRow extends ChoiceAgent {
  plan: string | null;
  free: boolean;
  oneClick: boolean;
}

const HINT_TEXT = 'text-[11px] text-muted-foreground';

function downloadFraction({ bytesDone, bytesTotal }: AgentInstallProgress): number {
  return bytesTotal ? Math.min(bytesDone / bytesTotal, 1) : 0;
}

function InstallProgress({ progress, label }: { progress: AgentInstallProgress; label: string }) {
  const downloading = progress.phase === 'downloading';
  const percent = downloading ? Math.round(downloadFraction(progress) * 100) : 100;
  return (
    <div className="space-y-2">
      <div
        role="progressbar"
        aria-label={`Installing ${label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1 overflow-hidden rounded-full bg-foreground/10"
      >
        <div
          className={cn(
            'h-full rounded-full bg-primary transition-[width] duration-500',
            !downloading && 'animate-pulse',
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className={HINT_TEXT}>
        {!downloading
          ? `Setting up ${label}`
          : progress.bytesTotal
            ? `Downloading ${formatFileSize(progress.bytesDone)} of ${formatFileSize(progress.bytesTotal)}`
            : 'Starting the download'}
      </p>
    </div>
  );
}

function ChoiceDetails({ row, os, install }: { row: ChoiceRow; os: InstallOs; install: AgentInstallState }) {
  if (install.kind === 'installing') {
    return <InstallProgress progress={install.progress} label={row.label} />;
  }
  if (install.kind === 'installed') {
    return <p className={HINT_TEXT}>{row.label} is installed.</p>;
  }
  return (
    <div className="space-y-2">
      {install.kind === 'failed' && (
        <p role="alert" className="text-xs text-danger">
          {installFailureText(install.errorCode, row.label)}
        </p>
      )}
      <AgentInstallSteps agentId={row.id} os={os} besideInstallButton={install.kind === 'offered'} />
    </div>
  );
}

export function AgentChoiceRowView({
  row,
  os,
  open,
  isFirst,
  install,
  onToggle,
  onInstall,
}: {
  row: ChoiceRow;
  os: InstallOs;
  open: boolean;
  isFirst: boolean;
  install: AgentInstallState;
  onToggle: () => void;
  onInstall: () => void;
}) {
  const canInstall = install.kind === 'offered' || install.kind === 'failed';
  const chevron = (
    <ChevronDown
      className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground/70 transition-transform', open && 'rotate-180')}
    />
  );
  return (
    <div className={cn(!isFirst && 'border-t border-border')}>
      <div className="flex items-center transition-colors hover:bg-foreground/[0.02]">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-4 py-3 text-left"
        >
          <Radio on={open} />
          <AgentTypeIcon agentTypeName={row.id} size={18} whiteForOpenAI />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[13px] text-foreground">{row.label}</span>
            {row.plan && <span className="text-xs text-muted-foreground">{row.plan}</span>}
          </span>
          {row.free && (
            <span className="rounded-md bg-green-500/10 px-1.5 py-0.5 text-[11px] text-green-600 dark:text-green-500">
              Free
            </span>
          )}
          {install.kind === 'installing' && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {install.progress.phase === 'downloading'
                ? `${Math.round(downloadFraction(install.progress) * 100)}%`
                : 'Setting up'}
            </span>
          )}
          {!canInstall && chevron}
        </button>
        {canInstall && (
          <>
            <Button variant="outline" size="sm" onClick={onInstall} className="h-7 text-xs">
              {install.kind === 'failed' ? 'Try again' : 'Install'}
            </Button>
            {/* The row's own button already opens it for keyboards and screen readers. */}
            <button type="button" onClick={onToggle} aria-hidden tabIndex={-1} className="cursor-pointer py-3 pl-3 pr-4">
              {chevron}
            </button>
          </>
        )}
      </div>
      <Collapse open={open}>
        <div className="px-4 pb-4 pl-[3.75rem]">
          <ChoiceDetails row={row} os={os} install={install} />
        </div>
      </Collapse>
    </div>
  );
}

function AgentChoiceRow({
  row,
  os,
  open,
  isFirst,
  machine,
  onSelect,
  onInstalled,
}: {
  row: ChoiceRow;
  os: InstallOs;
  open: boolean;
  isFirst: boolean;
  machine: MachineSummary | null;
  onSelect: (agentId: string | null) => void;
  onInstalled: () => void;
}) {
  const { state, install } = useAgentInstall(row.oneClick ? machine : null, row.id, onInstalled);
  return (
    <AgentChoiceRowView
      row={row}
      os={os}
      open={open}
      isFirst={isFirst}
      install={state}
      onToggle={() => onSelect(open ? null : row.id)}
      onInstall={() => {
        onSelect(row.id);
        install();
      }}
    />
  );
}

/**
 * "Which agent should I install?" for a machine that lacks the one wanted.
 *
 * Leads with the plan each agent runs on (`PLAN_CHOICES`): a Claude plan means
 * Claude Code, a ChatGPT plan means Codex, no plan means OpenCode's free
 * models. Every other not-installed agent sits behind "Show N more agents".
 * Nothing is open until the user picks a row, so no agent reads as the
 * recommended one. One row is open at a time, and picking the open row closes
 * it again (`onSelect(null)`). Picking is the caller's to act on (the
 * new-session page also makes it the session's agent, so once it is installed
 * the message goes straight out).
 */
export function AgentInstallChoices({
  agents,
  os,
  machine,
  selectedId,
  onSelect,
  onInstalled,
  className,
}: {
  /** Agents not installed on the machine, in display order. */
  agents: ChoiceAgent[];
  os: InstallOs;
  /** Null while the machine can't be reached; no Install button then. */
  machine: MachineSummary | null;
  selectedId: string | null;
  onSelect: (agentId: string | null) => void;
  onInstalled: () => void;
  className?: string;
}) {
  const leading: ChoiceRow[] = PLAN_CHOICES.flatMap((choice) => {
    const agent = agents.find((a) => a.id === choice.id);
    return agent ? [{ ...agent, plan: choice.plan, free: !!choice.free, oneClick: !!choice.oneClick }] : [];
  });
  const rest: ChoiceRow[] = agents
    .filter((a) => !PLAN_CHOICES.some((choice) => choice.id === a.id))
    .map((a) => ({ ...a, plan: null, free: false, oneClick: false }));
  // Open the long tail when asked, when there is nothing to lead with (all
  // three are installed already), or when the pick lives there (the picker's
  // Install on Gemini, say) so it never opens hidden behind the toggle.
  const [showMoreClicked, setShowMore] = useState(false);
  const showMore = showMoreClicked || leading.length === 0 || rest.some((a) => a.id === selectedId);
  const rows = showMore ? [...leading, ...rest] : leading;

  return (
    <div className={cn('space-y-2.5', className)}>
      <div className="overflow-hidden rounded-xl border border-border/60 bg-foreground/[0.03]">
        {rows.map((row, i) => (
          <AgentChoiceRow
            key={row.id}
            row={row}
            os={os}
            open={row.id === selectedId}
            isFirst={i === 0}
            machine={machine}
            onSelect={onSelect}
            onInstalled={onInstalled}
          />
        ))}
      </div>
      {rest.length > 0 && !showMore && (
        <button
          type="button"
          onClick={() => setShowMore(true)}
          className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          Show {rest.length} more {rest.length === 1 ? 'agent' : 'agents'}
          <ChevronDown className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}
