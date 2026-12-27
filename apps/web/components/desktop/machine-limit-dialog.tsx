'use client';

/**
 * `MachineLimitPrompt` as a dialog: the plan has no room for this computer.
 *
 * Worth interrupting for: the window signs in and shows the account's other
 * machines and sessions, so this computer is easily missed. The "No machines
 * connected" empty state tells the user to run the daemon, which is exactly
 * what is being refused.
 *
 * A Vicoa dialog, not Electron's native box: a native one is drawn in the
 * OS's own chrome and ignores the theme, the same reason `window.confirm` is
 * banned (see apps/web/AGENTS.md).
 *
 * Desktop-only by construction — the bridge is null on the web build, so the
 * status stays null and this renders nothing.
 */

import { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { openUpgradeDialog } from '@/components/billing/upgrade-dialog';
import { MachineLimitPrompt } from '@/components/desktop/machine-limit-prompt';
import { useDaemonCloudState, restartDesktopDaemon } from '@/lib/desktop-daemon';
import { useMachineLimitRecovery } from '@/lib/hooks/use-machine-limit-recovery';
import { onOpenMachineLimitDialog } from '@/lib/machine-limit';
import { toast } from '@/lib/toast';

export function MachineLimitDialog() {
  const { status, detail } = useDaemonCloudState();
  const [dismissed, setDismissed] = useState(false);
  // Never open during the hydration render. The server knows nothing about
  // the daemon, so SSR draws no dialog; opening one on the first client pass
  // changes the attributes Radix puts on <body> and React reports a
  // hydration mismatch it "won't patch up". One tick later is invisible.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (status !== 'machine_limit') setDismissed(false);
  }, [status]);

  useEffect(() => onOpenMachineLimitDialog(() => setDismissed(false)), []);

  // Nothing else on screen says that the upgrade or the replacement worked.
  const onConnected = useCallback(() => toast.success('This computer is connected'), []);
  useMachineLimitRecovery({
    surface: 'dialog',
    reconnect: restartDesktopDaemon,
    onConnected,
  });

  const open = mounted && status === 'machine_limit' && !dismissed;
  const dismiss = () => setDismissed(true);

  // The in-app plan picker, the same upgrade path as everywhere else in the
  // product. It is mounted by the dashboard shell, the shell this dialog lives
  // in, so it is always there when this is.
  const getPro = () => {
    dismiss();
    openUpgradeDialog('machine_limit');
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && dismiss()}>
      <DialogContent className="font-mono sm:max-w-md">
        <button
          type="button"
          aria-label="Close"
          onClick={dismiss}
          className="absolute right-3 top-3 z-10 flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
        <MachineLimitPrompt
          surface="dialog"
          detail={detail}
          onGetPro={getPro}
          heading={({ title, body }) => (
            <DialogHeader className="space-y-2">
              <DialogTitle className="pr-8">{title}</DialogTitle>
              <DialogDescription>{body}</DialogDescription>
            </DialogHeader>
          )}
        />
      </DialogContent>
    </Dialog>
  );
}
