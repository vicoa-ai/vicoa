'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { MobileAppDownload } from '@/components/dashboard/mobile-app-download';
import { trackMobileContinued, trackMobileViewed } from '@/lib/desktop-telemetry';

/**
 * The step after the agent scan. No screenshot: the intro already showed the
 * desktop-and-phone picture. One button that always advances, so no user is
 * trapped: "Skip for now" until a store link was clicked, "Continue" after.
 */
export function MobileAppStep({ onContinue }: { onContinue: () => void }) {
  const [openedStore, setOpenedStore] = useState(false);

  useEffect(() => {
    trackMobileViewed();
  }, []);

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-xl flex-1 flex-col justify-center gap-5 px-6 py-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold text-foreground">Get Vicoa on your Phone and Tablet</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Sign in with the same account and your sessions are there. You also get a notification
          when an agent finishes.
        </p>
      </div>

      <div className="rounded-xl border border-border/60 bg-foreground/[0.03] px-4 py-6">
        <MobileAppDownload showHeading={false} onStoreOpen={() => setOpenedStore(true)} />
      </div>

      <div className="flex items-center justify-end">
        <Button
          onClick={() => {
            trackMobileContinued(openedStore);
            onContinue();
          }}
          className="min-w-[140px]"
          variant={openedStore ? 'default' : 'secondary'}
        >
          {openedStore ? 'Continue' : 'Skip for now'}
        </Button>
      </div>
    </div>
  );
}
