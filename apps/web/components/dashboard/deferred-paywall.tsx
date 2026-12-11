'use client';

import { useEffect, useRef, useState } from 'react';
import { openUpgradeDialog } from '@/components/billing/upgrade-dialog';
import { useBillingSubscriptionRead } from '@/lib/billing-subscription';
import { clearDesktopPaywallPending, isDeferredPaywallDue } from '@/lib/desktop-onboarding';
import { deferredPaywallAction } from '@/lib/desktop-paywall';

/**
 * Opens the upgrade dialog once, on the first launch after the user has sent a
 * message from this install, if they are on Free. Setup arms it; this disarms
 * it. It checks at mount only, never on window focus.
 *
 * No desktop guard: only the desktop setup arms the flag.
 */
export function DeferredPaywall(): null {
  const [due, setDue] = useState(false);
  // Read after mount so the first client render matches the server's.
  useEffect(() => {
    setDue(isDeferredPaywallDue());
  }, []);

  const { data: plan, error } = useBillingSubscriptionRead(due);
  const settled = useRef(false);

  useEffect(() => {
    if (settled.current) return;
    const action = deferredPaywallAction({ due, plan, readFailed: error !== undefined });
    if (action === 'show' || action === 'drop') {
      // Disarm before opening: the offer is shown once even if the app quits first.
      settled.current = true;
      clearDesktopPaywallPending();
      if (action === 'show') openUpgradeDialog('first_return');
    }
  }, [due, plan, error]);

  return null;
}
