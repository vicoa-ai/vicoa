'use client';

/**
 * The in-app plan picker, as a large dialog over whatever the user was doing.
 * It shows the pricing page's own cards (`<PricingCards inApp />`), so plans,
 * prices and features read the same on the website and in the app.
 *
 * It replaces navigating to `/dashboard/upgrade` from inside the app: that
 * page renders outside the dashboard shell, so opening it unmounted the
 * session list and its live connection, and coming back loaded them all
 * again. The page stays for links from outside the app (the pricing page's
 * sign-up redirect).
 *
 * Mounted once by the dashboard shell, and by desktop setup, which is outside
 * it; anything in either opens the dialog with `openUpgradeDialog(entry)`. `entry` names the caller and rides on every
 * event the dialog emits, including the checkout events from its cards.
 *
 * Checkout: the desktop opens Stripe in the system browser and re-reads the
 * plan when the window regains focus, polling for a while because Stripe's
 * webhook can arrive after the user does, even once the dialog is closed. The
 * web navigates to Stripe and comes back to Settings → Billing.
 */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import posthog from 'posthog-js';
import { X } from 'lucide-react';
import { PricingCards } from '@/components/billing/pricing-cards';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { SEATS_PAGE_HREF, type UpgradeEntry } from '@/lib/billing';
import { refreshBillingSubscription, useBillingSubscription } from '@/lib/billing-subscription';
import { isPro } from '@/lib/desktop-paywall';
import { announceMachineRoom } from '@/lib/machine-limit';

const OPEN_EVENT = 'vicoa:open-upgrade-dialog';

export function openUpgradeDialog(entry: UpgradeEntry): void {
  window.dispatchEvent(new CustomEvent<UpgradeEntry>(OPEN_EVENT, { detail: entry }));
}

const PLAN_CHECK_EVERY_MS = 3000;
const PLAN_CHECKS_PER_FOCUS = 20;

const DEFAULT_COPY = {
  title: 'Upgrade your plan',
  body: 'Choose the plan that fits you. Manage your subscription from settings after checkout.',
};
const THIS_COMPUTER_COPY = {
  title: 'Upgrade to connect this computer',
  body: 'Pro has no limit on machines. This computer connects as soon as your upgrade goes through.',
};
const COPY_BY_ENTRY: Partial<Record<UpgradeEntry, { title: string; body: string }>> = {
  machine_limit: THIS_COMPUTER_COPY,
  desktop_setup: THIS_COMPUTER_COPY,
  machines_settings: {
    title: 'Upgrade to add more machines',
    body: 'Pro has no limit on machines. Manage your subscription from settings after checkout.',
  },
};

export function UpgradeDialog({ offerSeats = true }: { offerSeats?: boolean } = {}) {
  const [open, setOpen] = useState(false);
  const [entry, setEntry] = useState<UpgradeEntry | undefined>(undefined);
  // Desktop only: checkout is open in the browser, so the plan may change
  // when the window comes back into focus.
  const [awaitingBrowser, setAwaitingBrowser] = useState(false);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const openedFrom = (event as CustomEvent<UpgradeEntry>).detail;
      setEntry(openedFrom);
      setAwaitingBrowser(false);
      setOpen(true);
      posthog.capture('upgrade_page_viewed', { presentation: 'dialog', entry: openedFrom });
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  // SWR's `mutate(key)` fetches only while a hook reads that key; setup has no other.
  useBillingSubscription(awaitingBrowser);
  useEffect(() => {
    if (!awaitingBrowser) return;
    let timer: number | undefined;
    let latestLook = 0;
    const look = async (id: number, left: number) => {
      const plan = await refreshBillingSubscription();
      if (id !== latestLook) return;
      if (isPro(plan)) {
        posthog.capture('checkout_completed', { plan: 'pro', entry });
        setAwaitingBrowser(false);
        setOpen(false);
        announceMachineRoom();
      } else if (left > 1) {
        timer = window.setTimeout(() => void look(id, left - 1), PLAN_CHECK_EVERY_MS);
      }
    };
    const onFocus = () => {
      window.clearTimeout(timer);
      latestLook += 1;
      void look(latestLook, PLAN_CHECKS_PER_FOCUS);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      latestLook = -1;
      window.clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [awaitingBrowser, entry]);

  const copy = (entry && COPY_BY_ENTRY[entry]) ?? DEFAULT_COPY;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[calc(100vh-3rem)] max-w-[1180px] gap-0 overflow-y-auto p-6 custom-scrollbar sm:p-8 sm:rounded-2xl">
        <button
          type="button"
          aria-label="Close"
          onClick={() => setOpen(false)}
          className="absolute right-3 top-3 z-10 flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mb-5 text-center">
          <DialogTitle className="text-2xl font-semibold tracking-tight text-foreground">
            {copy.title}
          </DialogTitle>
          <p className="mt-2 text-sm text-muted-foreground">{copy.body}</p>
        </div>

        <PricingCards inApp entry={entry} onCheckoutInBrowser={() => setAwaitingBrowser(true)} />

        {awaitingBrowser && (
          <p className="mt-6 text-center text-xs leading-relaxed text-muted-foreground">
            Checkout is open in your browser. Your plan updates here when you come back.
          </p>
        )}

        {offerSeats && (
          <div className="mt-5 text-center text-xs text-muted-foreground">
            <Link
              href={SEATS_PAGE_HREF}
              onClick={() => {
                posthog.capture('pricing_cta_clicked', { plan: 'team', entry });
                setOpen(false);
              }}
              className="cursor-pointer underline-offset-4 transition-colors hover:text-foreground hover:underline"
            >
              Buying for a team? Choose seats
            </Link>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
