'use client';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/** A repo's committed worktree commands awaiting the user's OK. */
export interface PendingWorktreeCommands {
  commands: string[];
  /** Shown beside setup: approving lets it run unattended when a worktree is
   * removed. `null` = an older daemon that doesn't send it. */
  teardownCommands: string[] | null;
}

/** Confirm before running an untrusted repo's `vicoa.json` setup (a cloned repo
 * could ship a malicious command). Lists the teardown too, since approving lets
 * it run on its own later. `pending: null` = closed. */
export function WorktreeSetupConfirmDialog({
  pending,
  onCancel,
  onConfirm,
}: {
  pending: PendingWorktreeCommands | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const teardown = pending?.teardownCommands ?? null;
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Run this worktree&apos;s setup?</DialogTitle>
          <DialogDescription>
            This repository&apos;s <code className="font-mono">vicoa.json</code> wants to run
            these setup commands in the new worktree. Only run them if you trust this
            repository.
            {teardown?.length
              ? ' Its teardown commands will also run, without asking, when one of its worktrees is removed.'
              : ''}
            {/* Only a daemon that sends the teardown also checks the commands
                again later; an older one trusts the folder for good. */}
            {teardown ? ' Vicoa asks again if these commands change.' : ''}
          </DialogDescription>
        </DialogHeader>
        {teardown?.length ? (
          <p className="text-xs font-medium text-muted-foreground">Setup</p>
        ) : null}
        <pre className="custom-scrollbar max-h-48 overflow-auto rounded bg-muted p-3 text-xs font-mono">
          {pending?.commands.join('\n')}
        </pre>
        {teardown?.length ? (
          <>
            <p className="text-xs font-medium text-muted-foreground">
              Teardown, when a worktree is removed
            </p>
            <pre className="custom-scrollbar max-h-32 overflow-auto rounded bg-muted p-3 text-xs font-mono">
              {teardown.join('\n')}
            </pre>
          </>
        ) : null}
        <DialogFooter>
          <Button variant="outline" className="cursor-pointer" onClick={onCancel}>
            Not now
          </Button>
          <Button data-dialog-confirm className="cursor-pointer" onClick={onConfirm}>
            Run setup
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
