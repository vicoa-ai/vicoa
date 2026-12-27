'use client';

import { Check, Folders } from 'lucide-react';
import { ProjectIcon, projectLabel } from '@/components/dashboard/task-ui';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ProjectResponse } from '@/lib/backend-api';

/** A single pick; the Tasks page's project menu ticks several. */
export function ProjectScopeMenu({
  projects,
  project,
  onSelect,
}: {
  projects: ProjectResponse[];
  project: ProjectResponse | null;
  onSelect: (projectId: string | null) => void;
}) {
  const label = project ? projectLabel(project) : 'All projects';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="subtle" size="sm" className="h-7 min-w-0 gap-1.5 text-xs" title={label}>
          {project ? (
            <ProjectIcon project={project} className="size-3.5 shrink-0" />
          ) : (
            <Folders className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="max-w-40 truncate">{label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56 text-xs">
        <DropdownMenuItem className="cursor-pointer text-xs" onSelect={() => onSelect(null)}>
          <Folders className="size-3.5 text-muted-foreground" />
          All projects
          {!project && <Check className="ml-auto h-3 w-3" />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {projects.map((p) => (
          <DropdownMenuItem key={p.id} className="cursor-pointer text-xs" onSelect={() => onSelect(p.id)}>
            <ProjectIcon project={p} className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{projectLabel(p)}</span>
            {project?.id === p.id && <Check className="ml-auto h-3 w-3 shrink-0" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
