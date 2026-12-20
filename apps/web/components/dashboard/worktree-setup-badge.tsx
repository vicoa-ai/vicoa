'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { rpcWorktreeRunSetup, rpcWorktreeSetupStatus } from '@/components/files-git-panel/rpc';
import {
  createSetupBadgeModel,
  EMPTY_SETUP_VIEW,
  setupBadgeDisplay,
  type KnownSetupStatus,
  type SetupBadgeModel,
} from './worktree-setup-watch';

/** How long "Setup done" lingers before the chip disappears. */
const DONE_LINGER_MS = 8000;

/**
 * Chat-header chip (right cluster, before Share) for the session worktree's
 * setup run (committed vicoa.json, executed by the daemon in the background).
 * Sized like the icon buttons beside it. Reads the daemon's run record over
 * `worktree-setup-status`: spinner + "Setup 3/7" while running, a brief "Setup
 * done", or a persistent "Setup failed" — click for the per-command outcome and
 * the log tail, with a Retry; a refused run shows "Setup didn't start" instead.
 * Renders nothing when the daemon has no record (see `WorktreeSetupStatus`) or
 * the RPC errors.
 */
export function WorktreeSetupBadge({
  instanceId,
  machineId,
  cwd,
}: {
  instanceId: string | null;
  machineId: string | null;
  cwd: string | null;
}) {
  const [view, setView] = useState(EMPTY_SETUP_VIEW);
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const modelRef = useRef<SetupBadgeModel | null>(null);

  useEffect(() => {
    setView(EMPTY_SETUP_VIEW);
    setDismissed(false);
    if (!machineId || !cwd) return;
    const fetchStatus = async (): Promise<KnownSetupStatus | null> => {
      try {
        const s = await rpcWorktreeSetupStatus(machineId, cwd);
        return s.status === 'none' ? null : s;
      } catch {
        return null;
      }
    };
    const model = createSetupBadgeModel({
      instanceId,
      fetchStatus,
      onChange: (next) => {
        setView(next);
        if (next.status?.status === 'running') setDismissed(false);
      },
    });
    modelRef.current = model;
    model.refresh();
    // A terminal `npm ci` finishing while the tab was hidden: refresh on return.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') model.refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      model.stop();
      modelRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [instanceId, machineId, cwd]);

  const status = view.status;

  // "Setup done" lingers briefly, then the chip goes away on its own.
  useEffect(() => {
    if (status?.status !== 'succeeded' || open) return;
    const t = setTimeout(() => setDismissed(true), DONE_LINGER_MS);
    return () => clearTimeout(t);
  }, [status?.status, open]);

  const retry = useCallback(async () => {
    if (!machineId || status === null || status.status === 'running') return;
    setRetrying(true);
    try {
      await rpcWorktreeRunSetup(machineId, status.worktree_path, status.source_repo);
      modelRef.current?.expectRun();
    } catch {
      /* daemon offline / untrusted — the chip keeps showing the old outcome */
    } finally {
      setRetrying(false);
    }
  }, [machineId, status]);

  const display = setupBadgeDisplay(view, Date.now());
  if (display === null) return null;
  if (display.kind === 'refused') {
    return (
      <span
        role="status"
        title={display.detail}
        className="mr-1 inline-flex h-8 flex-shrink-0 items-center gap-1.5 px-2 text-sm text-destructive"
      >
        <CircleAlert className="h-3.5 w-3.5 flex-shrink-0" />
        <span>{display.label}</span>
        <span className="sr-only">{display.detail}</span>
      </span>
    );
  }
  if (status === null || dismissed) return null;
  const label = display.label;
  const tone =
    status.status === 'failed'
      ? 'text-destructive hover:bg-destructive/10'
      : status.status === 'succeeded'
        ? 'text-success hover:bg-success/10'
        : 'text-muted-foreground hover:bg-muted';
  const failedStep = status.commands.find((c) => c.status === 'failed') ?? null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Worktree setup — click for details"
        className={`mr-1 inline-flex h-8 flex-shrink-0 cursor-pointer items-center gap-1.5 rounded px-2 font-mono text-sm ${tone}`}
      >
        {status.status === 'running' ? (
          <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin" />
        ) : status.status === 'succeeded' ? (
          <Check className="h-3.5 w-3.5 flex-shrink-0" />
        ) : (
          <CircleAlert className="h-3.5 w-3.5 flex-shrink-0" />
        )}
        <span>{label}</span>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Worktree setup</DialogTitle>
            <DialogDescription>
              {status.status === 'running'
                ? 'Running the repository’s setup commands in this worktree on the machine.'
                : status.status === 'succeeded'
                  ? 'All setup commands finished.'
                  : failedStep
                    ? `Stopped at step ${failedStep.index}${
                        failedStep.timed_out
                          ? ' (timed out)'
                          : failedStep.aborted
                            ? ' (aborted)'
                            : failedStep.exit_code !== null
                              ? ` (exit ${failedStep.exit_code})`
                              : ''
                      }. Later steps did not run.`
                    : 'Setup did not complete.'}
            </DialogDescription>
          </DialogHeader>
          <ol className="space-y-1 text-xs font-mono">
            {status.commands.map((c) => (
              <li key={c.index} className="flex items-start gap-2">
                <span className="mt-0.5 w-3.5 flex-shrink-0">
                  {c.status === 'ok' ? (
                    <Check className="h-3.5 w-3.5 text-success" />
                  ) : c.status === 'failed' ? (
                    <CircleAlert className="h-3.5 w-3.5 text-destructive" />
                  ) : c.status === 'running' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                  ) : (
                    <span className="block h-3.5 w-3.5 text-center text-muted-foreground">·</span>
                  )}
                </span>
                <span
                  className={`break-all ${
                    c.status === 'pending' ? 'text-muted-foreground' : ''
                  }`}
                >
                  {c.command}
                </span>
              </li>
            ))}
          </ol>
          {status.output_tail.length > 0 && (
            <pre className="custom-scrollbar max-h-64 overflow-auto rounded bg-muted p-3 text-xs font-mono whitespace-pre-wrap">
              {status.output_tail}
            </pre>
          )}
          <DialogFooter>
            <Button variant="outline" className="cursor-pointer" onClick={() => setOpen(false)}>
              Close
            </Button>
            {status.status !== 'running' && (
              <Button
                className="cursor-pointer"
                disabled={retrying}
                onClick={() => void retry()}
              >
                {retrying ? 'Starting…' : 'Run setup again'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
