'use client';

import { useMemo } from 'react';
import { Virtuoso } from 'react-virtuoso';
import type { useCommits } from './use-commits';
import { useChanged } from '@/lib/hooks/use-changed';
import { buildCommitViewModels, buildDefaultColorMap, type CommitViewModel, type GraphColorId } from './commit-graph';
import { CommitRow } from './commit-row';
import { CommitFiles } from './commit-files';
import { SCROLL_STYLE } from './styles';

type CommitsApi = ReturnType<typeof useCommits>;

function CommitItem({
  viewModel,
  colorMap,
  commits,
  wrapLines,
  splitView,
}: {
  viewModel: CommitViewModel;
  colorMap: Map<string, GraphColorId>;
  commits: CommitsApi;
  wrapLines: boolean;
  splitView: boolean;
}) {
  const { id } = viewModel.item;
  const expanded = commits.expandedCommits.has(id);
  const toggled = useChanged(expanded);
  return (
    <div>
      <CommitRow
        viewModel={viewModel}
        colorMap={colorMap}
        expanded={expanded}
        onToggle={() => commits.toggleCommit(id)}
      />
      {expanded && (
        <div className={toggled ? 'motion-fade-in' : undefined}>
          <CommitFiles
            commit={viewModel.item}
            files={commits.filesByCommit.get(id)}
            diffs={commits.commitDiffs}
            expandedFiles={commits.expandedFiles}
            wrapLines={wrapLines}
            splitView={splitView}
            onToggleFile={commits.toggleFile}
          />
        </div>
      )}
    </div>
  );
}

/** The scrollable body of the Commits pane: a virtualized commit list (rows
 *  expand inline to files → diffs) plus a Load-more footer. The collapse/resize
 *  chrome is its parent's. */
export function CommitsSection({
  commits,
  wrapLines,
  splitView,
}: {
  commits: CommitsApi;
  wrapLines: boolean;
  splitView: boolean;
}) {
  const colorMap = useMemo(
    () => buildDefaultColorMap(commits.currentRef, commits.upstreamRef),
    [commits.currentRef, commits.upstreamRef],
  );
  const viewModels = useMemo(
    () => buildCommitViewModels(commits.commits, colorMap, commits.currentRef),
    [commits.commits, colorMap, commits.currentRef],
  );

  if (commits.logError && commits.commits.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground font-mono">
        {commits.logError === 'not_a_repo'
          ? 'Not a git repository'
          : `Could not load history (${commits.logError})`}
      </div>
    );
  }
  if (commits.commits.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground font-mono">
        {commits.logLoading ? 'Loading history…' : 'No commits yet'}
      </div>
    );
  }

  return (
    <Virtuoso
      className={`h-full ${SCROLL_STYLE}`}
      data={viewModels}
      itemContent={(_index, vm) => (
        <CommitItem viewModel={vm} colorMap={colorMap} commits={commits} wrapLines={wrapLines} splitView={splitView} />
      )}
      components={{
        Footer: () =>
          commits.hasMore ? (
            <button
              type="button"
              onClick={commits.loadMore}
              className="w-full py-2 text-center text-xs font-mono text-muted-foreground hover:text-foreground"
            >
              {commits.logLoading ? 'Loading…' : 'Load more'}
            </button>
          ) : null,
      }}
    />
  );
}
