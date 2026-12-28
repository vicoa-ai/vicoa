'use client';

import { Plus } from 'lucide-react';

import { fileableProjects } from '@/components/dashboard/session-project-choices';
import { ChipDropdown, TickItem } from '@/components/dashboard/session-config-dropdown';
import { NO_PROJECT_LABEL, ProjectIcon, projectLabel } from '@/components/dashboard/task-ui';
import type { ProjectResponse } from '@/lib/backend-api';

/** What an agent can be given to work on: for a team's agent the team's
 *  projects, which each member has somewhere else; for one's own the projects
 *  with a folder on `machineId`, or on any computer when it is null. */
export function agentProjects(
  projects: Iterable<ProjectResponse>,
  { teamId, machineId }: { teamId: string | null; machineId: string | null },
): ProjectResponse[] {
  return fileableProjects(projects).filter((project) =>
    teamId
      ? project.team_id === teamId
      : project.directories.some(({ machine_id }) => machineId === null || machine_id === machineId),
  );
}

export function AgentProjectChip({
  options,
  project,
  onPick,
  disabled,
  side,
}: {
  options: readonly ProjectResponse[];
  project: ProjectResponse | null;
  onPick: (project: ProjectResponse | null) => void;
  disabled?: boolean;
  side?: 'top' | 'bottom';
}) {
  if (!project && (disabled || options.length === 0)) return null;
  return (
    <ChipDropdown
      title="Project"
      disabled={disabled}
      side={side}
      contentClassName="w-56"
      chevron={project !== null}
      chip={
        <>
          {project ? <ProjectIcon project={project} /> : <Plus className="size-3.5 shrink-0" />}
          <span className="min-w-0 truncate">{project ? project.name : 'Link project'}</span>
        </>
      }
    >
      {(close) =>
        [...(project ? [null] : []), ...options].map((option) => (
          <TickItem
            key={option?.id ?? NO_PROJECT_LABEL}
            leading={<ProjectIcon project={option} />}
            label={projectLabel(option)}
            isSelected={option?.id === project?.id}
            isPending={false}
            onClick={() => {
              close();
              onPick(option);
            }}
          />
        ))
      }
    </ChipDropdown>
  );
}
