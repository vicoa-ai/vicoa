'use client';

import { useCallback, useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useSessionOperations } from '@/lib/hooks/use-session-operations';

/** Asks first. `onArchived` runs for each session it archived. */
export function useStopRun(onArchived?: (sessionId: string) => void): {
  requestStopRun: (sessionId: string, openSessions: number) => void;
  stopRunDialog: ReactNode;
} {
  const { stopRun } = useSessionOperations();
  const [pending, setPending] = useState<{ sessionId: string; openSessions: number } | null>(null);

  const requestStopRun = useCallback(
    (sessionId: string, openSessions: number) => setPending({ sessionId, openSessions }),
    [],
  );

  const confirm = async () => {
    if (!pending) return;
    setPending(null);
    const archived = await stopRun(pending.sessionId);
    for (const id of archived) onArchived?.(id);
  };

  const count = pending?.openSessions ?? 0;
  const stopRunDialog = (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
      <DialogContent className="font-mono">
        <DialogHeader>
          <DialogTitle>Stop Run</DialogTitle>
          <DialogDescription>
            This stops what the session is doing now and archives{' '}
            {count === 1 ? 'the session it started' : `the ${count} sessions it started`}. The session
            itself stays open.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setPending(null)}>
            Cancel
          </Button>
          <Button
            data-dialog-confirm
            variant="destructive"
            onClick={() => void confirm()}
            className="text-destructive-foreground"
          >
            Stop Run
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { requestStopRun, stopRunDialog };
}
