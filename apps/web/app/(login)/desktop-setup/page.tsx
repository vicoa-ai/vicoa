'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AgentScanStep } from '@/components/desktop/agent-scan-step';
import { CustomizeLookStep } from '@/components/desktop/customize-look-step';
import { hasSavedTheme } from '@/components/theme-provider';
import { markDesktopPaywallPending, markDesktopSetupDone } from '@/lib/desktop-onboarding';
import { trackOnboardingCompleted, trackScanContinued } from '@/lib/desktop-telemetry';
import { DRAG_REGION } from '@/lib/app-region';

/**
 * Post-sign-in setup: pick a color scheme, then the agent scan. The scan is last
 * because the daemon is still starting right after sign-in.
 *
 * Deliberately NOT in DesktopAuthGate's AUTH_ROUTES — it needs cloud mode and
 * a session, which is exactly how the gate already treats a non-auth route.
 * The gate sends a freshly signed-in shell here while the setup flag is unset,
 * and straight to /dashboard once it's set.
 *
 * No paywall here: it rarely converted before the user had seen the product
 * work. Finishing setup arms it (`markDesktopPaywallPending`) and
 * `DeferredPaywall` shows it once, after a first message.
 *
 * Every exit — finished or skipped — sets the flag and lands on
 * /dashboard (which middleware forwards to New Session). There is no path
 * through here that can trap a user.
 */
export default function DesktopSetupPage() {
  const router = useRouter();
  const done = useRef(false);
  const [step, setStep] = useState<'look' | 'scan' | null>(null);

  useEffect(() => {
    setStep(hasSavedTheme() ? 'scan' : 'look');
  }, []);

  const onScanContinue = useCallback(
    (skipped: boolean, installedCount: number) => {
      if (done.current) return;
      done.current = true;
      trackScanContinued(skipped);
      markDesktopSetupDone();
      markDesktopPaywallPending();
      trackOnboardingCompleted(installedCount);
      router.replace('/dashboard');
    },
    [router]
  );

  return (
    <div className="flex h-screen flex-col bg-background">
      {/* Frameless-window drag strip (traffic lights float over it). */}
      <div style={DRAG_REGION} className="h-11 shrink-0" />
      <div className="custom-scrollbar flex flex-1 flex-col overflow-y-auto">
        {step === 'look' && <CustomizeLookStep onContinue={() => setStep('scan')} />}
        {step === 'scan' && <AgentScanStep onContinue={onScanContinue} />}
      </div>
    </div>
  );
}
