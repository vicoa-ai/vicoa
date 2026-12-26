'use client';

import { useEffect } from 'react';

import { ImportButton, ImportProjectList } from '@/components/dashboard/import-lists';
import { Button } from '@/components/ui/button';
import { trackImportContinued, trackImportViewed } from '@/lib/desktop-telemetry';
import { useProjectPick } from '@/lib/hooks/use-project-pick';
import { sessionCount, type ImportableProject } from '@/lib/session-import';
import { startImport } from '@/lib/session-import-queue';

export function ImportSessionsStep({
  projects,
  onDone,
}: {
  projects: ImportableProject[];
  onDone: () => void;
}) {
  const { selected, setSelected, projectCount, items } = useProjectPick(projects);

  useEffect(() => {
    trackImportViewed(
      projects.length,
      projects.reduce((sum, project) => sum + sessionCount(project), 0),
    );
  }, [projects]);

  const skip = () => {
    trackImportContinued(0, 0);
    onDone();
  };
  const importPicked = () => {
    trackImportContinued(projectCount, items.length);
    startImport(items, 'onboarding');
    onDone();
  };

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-xl flex-1 flex-col justify-center gap-5 px-6 py-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold text-foreground">Bring in your past sessions</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Vicoa found sessions you ran on this computer outside Vicoa. Import them to see their
          history and keep going, here or on your phone.
        </p>
      </div>
      <ImportProjectList projects={projects} selected={selected} onChange={setSelected} />
      <div className="flex items-center justify-between">
        <Button variant="ghost" onClick={skip} className="-ml-4 text-muted-foreground">
          Skip
        </Button>
        <ImportButton count={items.length} onClick={importPicked} />
      </div>
    </div>
  );
}
