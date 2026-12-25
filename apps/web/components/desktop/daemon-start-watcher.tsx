'use client';

import { useEffect } from 'react';
import { useDaemonCloudState } from '@/lib/desktop-daemon';
import { trackDaemonStartFailed, trackDaemonStartSlow } from '@/lib/desktop-telemetry';
import { toast } from '@/lib/toast';

const PAGES_WITH_THEIR_OWN_NOTICE = ['/desktop-setup', '/dashboard/sessions/new'];

export function DaemonStartWatcher() {
  const { daemon, failure, retryingAfterTimeout } = useDaemonCloudState();
  const failed = daemon === 'failed';

  useEffect(() => {
    if (retryingAfterTimeout) trackDaemonStartSlow();
  }, [retryingAfterTimeout]);

  useEffect(() => {
    if (!failed) return;
    trackDaemonStartFailed(failure);
    if (PAGES_WITH_THEIR_OWN_NOTICE.includes(window.location.pathname)) return;
    toast.error('Vicoa needs a restart', {
      description: 'Sessions on this computer can\'t run until you quit and reopen the app.',
    });
  }, [failed, failure]);

  return null;
}
