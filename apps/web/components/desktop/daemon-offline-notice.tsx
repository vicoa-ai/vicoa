'use client';

import { useState } from 'react';
import { ComposerNotice, type ComposerNoticeCopy } from '@/components/dashboard/composer-notice';
import { ReportIssueDialog } from '@/components/dashboard/report-issue-dialog';
import { Button } from '@/components/ui/button';
import { restartDesktopDaemon, type DaemonFailure } from '@/lib/desktop-daemon';
import type { DesktopOfflineCause } from '@/lib/desktop-offline-cause';
import { getAppVersion } from '@/lib/desktop-updates';
import { openMachineLimitDialog } from '@/lib/machine-limit';

type KnownOfflineCause = Exclude<DesktopOfflineCause, 'unknown'>;

/** Vicoa is the subject, never "this machine": the user is sitting at it. */
export const DAEMON_OFFLINE_COPY: Record<KnownOfflineCause, ComposerNoticeCopy> = {
  starting: { tone: 'progress', title: 'Vicoa is still starting up' },
  reconnecting: {
    tone: 'progress',
    title: 'Vicoa lost its connection',
    description: 'It reconnects on its own once you\'re back online.',
  },
  stopped: { tone: 'warning', title: 'Vicoa needs a restart' },
  signed_out: {
    tone: 'warning',
    title: 'Vicoa couldn\'t confirm your sign-in',
    description: 'Sign out and sign back in.',
  },
  plan_full: {
    tone: 'warning',
    title: 'Vicoa hasn\'t connected this computer',
    description: 'Your plan has no room for another machine.',
  },
};

const RETRYING_COPY: ComposerNoticeCopy = {
  tone: 'progress',
  title: 'Vicoa is taking longer than usual to start',
  description: 'Trying again now.',
};

const STILL_FAILING_COPY: Record<DaemonFailure | 'unknown', string> = {
  crashed: 'Its background service keeps crashing. Try quitting and reopening the app.',
  timed_out: 'Its background service isn\'t responding. Try quitting and reopening the app.',
  missing: 'Part of the app is missing. Reinstall Vicoa to fix it.',
  download_failed:
    'A required download didn\'t finish. Check your internet connection, then restart.',
  unknown: 'Try quitting and reopening the app.',
};

const MAX_REPORTED_ERROR = 400;

export function daemonReport(
  failure: DaemonFailure | null,
  error: string,
  version: string | null,
): string {
  return [
    'Vicoa can\'t start on this computer, and restarting it didn\'t help.',
    '',
    `Reason: ${failure ?? 'unknown'}`,
    `Error: ${error.slice(0, MAX_REPORTED_ERROR) || 'none reported'}`,
    `App version: ${version ?? 'unknown'}`,
  ].join('\n');
}

function ActionButton({
  label,
  onClick,
  disabled,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="soft"
      size="sm"
      className="h-7 rounded-lg text-xs"
      onClick={onClick}
      disabled={disabled}
    >
      {label}
    </Button>
  );
}

export function DaemonOfflineNoticeView({
  cause,
  failure,
  retrying,
  restarting,
  restartFailed,
  onRestart,
  onReport,
  onSeeOptions,
}: {
  cause: KnownOfflineCause;
  failure: DaemonFailure | null;
  retrying: boolean;
  restarting: boolean;
  restartFailed: boolean;
  onRestart: () => void;
  onReport: () => void;
  onSeeOptions: () => void;
}) {
  const stillFailing = cause === 'stopped' && restartFailed;
  const startingCopy = retrying ? RETRYING_COPY : DAEMON_OFFLINE_COPY.starting;
  const calmCopy = cause === 'starting' ? startingCopy : DAEMON_OFFLINE_COPY[cause];
  const copy: ComposerNoticeCopy = stillFailing
    ? {
        tone: 'warning',
        title: 'Vicoa still can\'t start',
        description: STILL_FAILING_COPY[failure ?? 'unknown'],
      }
    : calmCopy;
  const canRestart = cause === 'starting' || cause === 'stopped';
  return (
    <ComposerNotice
      {...copy}
      tone={restarting ? 'progress' : copy.tone}
      actions={
        cause === 'plan_full' ? (
          <ActionButton label="See options" onClick={onSeeOptions} />
        ) : (
          canRestart && (
            <>
              {stillFailing && <ActionButton label="Report issue" onClick={onReport} />}
              <ActionButton
                label={restarting ? 'Restarting…' : 'Restart'}
                onClick={onRestart}
                disabled={restarting}
              />
            </>
          )
        )
      }
    />
  );
}

export function DaemonOfflineNotice({
  cause,
  failure,
  error,
  retrying,
}: {
  cause: KnownOfflineCause;
  failure: DaemonFailure | null;
  error: string;
  retrying: boolean;
}) {
  const [restarting, setRestarting] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const onRestart = async () => {
    setRestarting(true);
    setRestartFailed(!(await restartDesktopDaemon()));
    setRestarting(false);
  };
  const onReport = async () => setReport(daemonReport(failure, error, await getAppVersion()));
  return (
    <>
      <DaemonOfflineNoticeView
        cause={cause}
        failure={failure}
        retrying={retrying}
        restarting={restarting}
        restartFailed={restartFailed}
        onRestart={onRestart}
        onReport={onReport}
        onSeeOptions={openMachineLimitDialog}
      />
      {report !== null && (
        <ReportIssueDialog open initialMessage={report} onOpenChange={() => setReport(null)} />
      )}
    </>
  );
}
