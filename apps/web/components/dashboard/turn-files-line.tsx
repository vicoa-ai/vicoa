'use client';

import { FileChip } from '@/components/dashboard/tool-use-display';
import type { EditedFileSummary, ToolUseAgentType } from '@/components/dashboard/tool-use-parsing';
import { useChanged } from '@/lib/hooks/use-changed';
import { cn } from '@/lib/utils';

const MAX_FILES = 5;

export function TurnFilesLine({
  files,
  arrives,
  expanded,
  onToggle,
  agentType,
  projectPath,
}: {
  files: EditedFileSummary[];
  arrives: boolean;
  expanded: boolean;
  onToggle: () => void;
  agentType: ToolUseAgentType;
  projectPath?: string | null;
}) {
  const toggled = useChanged(expanded);
  const ordered = [...files.filter((file) => !file.deleted), ...files.filter((file) => file.deleted)];
  const shown = expanded ? ordered : ordered.slice(0, MAX_FILES);
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-1.5 px-4 text-sm leading-relaxed text-muted-foreground',
        arrives && 'motion-fade-in',
      )}
    >
      {shown.map((file, index) => {
        const startsGroup = index === 0 || file.deleted !== shown[index - 1].deleted;
        return (
          <span
            key={file.fullPath}
            className={cn('flex min-w-0 items-center gap-1.5', toggled && index >= MAX_FILES && 'motion-fade-in')}
          >
            {startsGroup && <span>{file.deleted ? 'Deleted' : 'Edited'}</span>}
            <FileChip
              inline
              nameOnly
              fileName={file.fileName}
              fullPath={file.fullPath}
              deleted={file.deleted}
              diffStat={file.diffStat}
              diffContent={file.diffContent}
              agentType={agentType}
              projectPath={projectPath}
            />
          </span>
        );
      })}
      {ordered.length > MAX_FILES && (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="cursor-pointer transition-colors hover:text-foreground"
        >
          {expanded ? 'Show less' : `+${ordered.length - MAX_FILES} more`}
        </button>
      )}
    </div>
  );
}
