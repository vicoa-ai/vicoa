'use client';

import { createContext, useContext, useMemo, type KeyboardEvent, type ReactNode } from 'react';

import { FileChip } from '@/components/dashboard/file-chip';
import { useFileLinks } from '@/components/dashboard/file-link-context';
import { peekResolvedPath, resolvePath, useResolvedPath, type ResolvedPathKind } from '@/lib/hooks/use-resolved-path';
import { workspaceRelativePath, type WorkspaceFileLink } from '@/lib/message-links';
import type { PathCandidate } from '@/lib/message-paths';
import { isTextSelectionClick } from '@/lib/text-selection';

/** Inside a markdown link already: a code span in its text stays code, so one
 *  click target doesn't sit inside another. */
const InLinkContext = createContext(false);

export function InLink({ children }: { children: ReactNode }) {
  return <InLinkContext.Provider value>{children}</InLinkContext.Provider>;
}

export function useInLink(): boolean {
  return useContext(InLinkContext);
}

function describe(kind: ResolvedPathKind, path: string, line?: number): string {
  if (kind === 'dir') return path ? `Show ${path} in Files` : 'Show the project folder in Files';
  return line ? `Open ${path}:${line}` : `Open ${path}`;
}

/**
 * What `candidate` names, as a chip that opens it, once the machine says it
 * exists; until then, or when it doesn't, `children` as written.
 */
export function LocalPath({
  candidate,
  children,
  showParent = false,
}: {
  candidate: PathCandidate;
  children: ReactNode;
  showParent?: boolean;
}) {
  const links = useFileLinks();
  const inLink = useInLink();
  const relative = useMemo(
    () => (links.openFile && !inLink ? workspaceRelativePath(candidate.path, links) : null),
    [links, inLink, candidate.path],
  );
  const kind = useResolvedPath(links.machineId, links.cwd, relative);
  // A folder written with a trailing slash that turns out to be a file (or the
  // reverse) is still opened as what it is.
  const open =
    relative === null
      ? null
      : kind === 'file' && links.openFile
        ? () => links.openFile?.({ path: relative, ...(candidate.line ? { line: candidate.line } : {}) })
        : kind === 'dir' && links.openFolder
          ? () => links.openFolder?.(relative)
          : null;
  if (!open || relative === null || !kind) return <>{children}</>;
  const label = describe(kind, relative, candidate.line);
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={label}
      className="group/path inline-block max-w-full cursor-pointer select-text align-baseline"
      onClick={(event) => {
        if (isTextSelectionClick(event)) return;
        open();
      }}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        open();
      }}
    >
      <FileChip
        // The project folder itself is '' relative to itself: shown by name.
        path={relative || (links.cwd ?? '')}
        dir={kind === 'dir'}
        line={candidate.line}
        showParent={showParent && relative !== ''}
        title={label}
        className="group-hover/path:bg-foreground/[0.1]"
      />
    </span>
  );
}

/**
 * Open a markdown link's workspace file, or its folder if that is what the
 * path turns out to be (`[shots](shots/)` arrives without its slash).
 */
export function useOpenLinkedPath(): ((file: WorkspaceFileLink) => void) | null {
  const links = useFileLinks();
  const { openFile, openFolder, machineId, cwd } = links;
  return useMemo(() => {
    if (!openFile) return null;
    return (file: WorkspaceFileLink) => {
      if (!openFolder || !machineId || !cwd) {
        openFile(file);
        return;
      }
      const known = peekResolvedPath(machineId, cwd, file.path);
      const act = (kind: ResolvedPathKind | null) => {
        if (kind === 'dir') openFolder(file.path);
        else openFile(file);
      };
      if (known) act(known);
      else void resolvePath(machineId, cwd, file.path).then(act);
    };
  }, [openFile, openFolder, machineId, cwd]);
}
