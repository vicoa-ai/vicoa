'use client';

import { useRef, type ReactNode } from 'react';
import { GitCompareArrows } from 'lucide-react';
import { CollapseOf } from '@/components/ui/collapse';
import { RollingNumber } from '@/components/ui/rolling-number';
import type { BranchCompare, BranchCompareSnapshot } from './branch-compare';
import { shortRef } from './base-choices';
import {
  ChangesSkeleton,
  DAEMON_UNREACHABLE_CODES,
  GitErrorBody,
  GitOfflineBanner,
  Section,
  type SubmoduleView,
} from './git-tab';
import type { GitCompareResult } from './rpc';
import { SCROLL_STYLE } from './styles';
import { useFadeOnChange } from '@/lib/hooks/use-fade-on-change';
import { useRevealClass } from '@/lib/hooks/use-reveal-class';
import { cn } from '@/lib/utils';

const NO_SUBMODULES: SubmoduleView = {
  enabled: false,
  submodules: new Map(),
  submoduleDiffs: new Map(),
  expandedSubFiles: new Set(),
  onToggleSubFile: () => {},
};
const NOTHING_PENDING = new Set<string>();

function Message({ children, action }: { children: ReactNode; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-sm text-muted-foreground font-mono">
      <GitCompareArrows className="h-6 w-6" />
      <div className="max-w-sm">{children}</div>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="cursor-pointer text-xs underline underline-offset-2 hover:text-foreground"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

function CompareError({
  code,
  base,
  onUseDefault,
}: {
  code: string;
  base: string | null;
  onUseDefault: () => void;
}) {
  const toDefault = base ? { label: 'Compare with the default branch', onClick: onUseDefault } : undefined;
  switch (code) {
    case 'no_handler':
      return <Message>Update the daemon on this machine to compare branches.</Message>;
    case 'no_base':
      return <Message>This repository has no main branch to compare with. Pick a branch above.</Message>;
    case 'unknown_base':
      return <Message action={toDefault}>{base ? shortRef(base) : 'That branch'} is no longer in this repository.</Message>;
    case 'no_merge_base':
      return (
        <Message action={toDefault}>
          This branch shares no history with {base ? shortRef(base) : 'the default branch'}. A shallow clone can cause this.
        </Message>
      );
    case 'no_commits':
      return <Message>This repository has no commits yet.</Message>;
    default:
      if (code === 'not_a_repo' || code === 'not_connected' || DAEMON_UNREACHABLE_CODES.has(code)) {
        return <GitErrorBody code={code} />;
      }
      return <Message>Couldn&apos;t compare branches ({code})</Message>;
  }
}

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}

function Summary({ result, uncommittedCount }: { result: GitCompareResult; uncommittedCount: number }) {
  const additions = result.files.reduce((n, file) => n + file.additions, 0);
  const deletions = result.files.reduce((n, file) => n + file.deletions, 0);
  const origin = [
    plural(result.ahead, 'commit'),
    ...(uncommittedCount > 0 ? [`${uncommittedCount} uncommitted`] : []),
    ...(result.behind > 0 ? [`${result.behind} behind`] : []),
  ].join(', ');
  const behind =
    result.behind > 0
      ? ` ${result.base_name} has ${plural(result.behind, 'commit')} this branch doesn't have; they are left out.`
      : '';
  return (
    <div className="flex items-center gap-2">
      <span className="flex-shrink-0">{plural(result.file_count ?? result.files.length, 'file')}</span>
      <span className="flex-shrink-0">
        <span className="text-emerald-600 dark:text-emerald-400"><RollingNumber prefix="+" value={additions} /></span>
        <span className="ml-1 text-red-600 dark:text-red-400"><RollingNumber prefix="-" value={deletions} /></span>
      </span>
      <span
        className="ml-auto min-w-0 truncate"
        title={`Since this branch left ${result.base_name}, uncommitted changes included.${behind}`}
      >
        {origin}
      </span>
    </div>
  );
}

export function BranchTab({
  compare,
  store,
  base,
  uncommittedCount,
  wrapLines,
  splitView,
  splitDiffEnabled,
  treeView,
  onUseDefaultBase,
  onOpenFile,
}: {
  compare: BranchCompareSnapshot;
  store: BranchCompare | null;
  /** Full ref; null for the default branch. */
  base: string | null;
  uncommittedCount: number;
  wrapLines: boolean;
  splitView: boolean;
  splitDiffEnabled: boolean;
  treeView: boolean;
  onUseDefaultBase: () => void;
  onOpenFile: (path: string, opts?: { newTab?: boolean }) => void;
}) {
  const { result, error, diffs, expanded } = compare;
  const revealClass = useRevealClass(!result);
  const listRef = useRef<HTMLDivElement>(null);
  useFadeOnChange(listRef, `${treeView} ${splitView} ${wrapLines}`);
  if (!result) {
    if (error) return <CompareError code={error} base={base} onUseDefault={onUseDefaultBase} />;
    return <ChangesSkeleton />;
  }
  return (
    <div className={cn('flex h-full min-h-0 flex-col', revealClass)}>
      <CollapseOf value={error}>{(code) => <GitOfflineBanner code={code} />}</CollapseOf>
      {result.files.length === 0 ? (
        <Message>No changes compared with {result.base_name}</Message>
      ) : (
        <div ref={listRef} className={`min-h-0 flex-1 overflow-auto ${SCROLL_STYLE}`}>
          <Section
            header={<Summary result={result} uncommittedCount={uncommittedCount} />}
            entries={result.files}
            staged={false}
            diffs={diffs}
            expanded={expanded}
            wrapLines={wrapLines}
            splitView={splitView}
            splitDiffEnabled={splitDiffEnabled}
            treeView={treeView}
            submoduleView={NO_SUBMODULES}
            pendingPaths={NOTHING_PENDING}
            onToggle={(path) => store?.toggle(path)}
            onOpenFile={onOpenFile}
          />
          {result.did_hit_limit && (
            <div className="px-3 py-2 text-[11px] font-mono text-muted-foreground">
              Showing the first {result.files.length} of {result.file_count} files.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
