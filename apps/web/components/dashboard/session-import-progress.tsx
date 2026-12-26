'use client';

import { CollapseOf } from '@/components/ui/collapse';
import { RollingNumber } from '@/components/ui/rolling-number';
import { useImportProgress } from '@/lib/session-import-queue';

export function SessionImportProgress() {
  const progress = useImportProgress();
  return (
    <CollapseOf value={progress}>
      {({ done, total }) => (
        <div className="pb-2">
          <div className="space-y-2 rounded-lg border border-border/60 bg-muted/40 px-3.5 py-2.5 shadow-sm">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="truncate font-medium text-foreground">Importing sessions</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                <RollingNumber value={done} /> of {total}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Importing sessions"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={done}
              className="h-1 overflow-hidden rounded-full bg-foreground/10"
            >
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-500"
                style={{ width: `${(done / total) * 100}%` }}
              />
            </div>
          </div>
        </div>
      )}
    </CollapseOf>
  );
}
