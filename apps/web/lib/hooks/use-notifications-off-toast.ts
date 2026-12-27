'use client';

import { useEffect } from 'react';
import { BellOff } from 'lucide-react';
import {
  NOTIFICATION_NUDGE_EVENT,
  dismissNotificationNudge,
  getDesktopNotificationsBridge,
  readNotificationAuthorization,
  shouldShowNotificationNudge,
} from '@/lib/desktop-notifications';
import { getDesktopPlatform } from '@/lib/runtime-config';
import { toast } from '@/lib/toast';

async function notificationsAreBlocked(): Promise<boolean> {
  const status = await readNotificationAuthorization();
  return status === 'denied' || status === 'not-determined';
}

/**
 * An unknown status stays silent: Linux never has one, so guessing would show
 * this to every user there.
 */
export function useNotificationsOffToast(): void {
  useEffect(() => {
    const bridge = getDesktopNotificationsBridge();
    if (bridge === null) return;
    let cancelled = false;
    let toastId: number | null = null;

    const sync = async () => {
      const due = shouldShowNotificationNudge() && (await notificationsAreBlocked());
      if (cancelled) return;
      if (!due) {
        if (toastId !== null) toast.dismiss(toastId);
        toastId = null;
      } else if (toastId === null) {
        toastId = toast.notice('Notifications are off for Vicoa', {
          icon: BellOff,
          description: 'Turn them on to know when a session needs you.',
          action: {
            label: getDesktopPlatform() === 'win32' ? 'Open Settings' : 'Open System Settings',
            onClick: () => {
              void bridge.openNotificationSettings();
              dismissNotificationNudge();
            },
          },
          onClose: dismissNotificationNudge,
        });
      }
    };
    const onChange = () => void sync();
    const onFocus = () => {
      if (toastId !== null) void sync();
    };

    onChange();
    window.addEventListener(NOTIFICATION_NUDGE_EVENT, onChange);
    window.addEventListener('focus', onFocus);
    const unsubscribe = bridge.onAuthorizationChange?.(onChange);
    return () => {
      cancelled = true;
      if (toastId !== null) toast.dismiss(toastId);
      window.removeEventListener(NOTIFICATION_NUDGE_EVENT, onChange);
      window.removeEventListener('focus', onFocus);
      unsubscribe?.();
    };
  }, []);
}
