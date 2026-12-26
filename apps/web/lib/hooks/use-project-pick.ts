import { useState } from 'react';
import { sessionsToImport, type ImportableProject, type ImportItem } from '@/lib/session-import';

/**
 * `projects` is last used first, so the latest one starts ticked. A ticked project
 * that leaves `projects` stays ticked for when it is back.
 */
export function useProjectPick(projects: ImportableProject[]): {
  selected: ReadonlySet<string>;
  setSelected: (next: ReadonlySet<string>) => void;
  projectCount: number;
  items: ImportItem[];
} {
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(projects.slice(0, 1).map((project) => project.id)),
  );
  const picked = projects.filter((project) => selected.has(project.id));
  return {
    selected,
    setSelected,
    projectCount: picked.length,
    items: picked.flatMap(sessionsToImport),
  };
}
