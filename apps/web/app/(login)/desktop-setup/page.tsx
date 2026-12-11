'use client';

import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AgentScanStep } from '@/components/desktop/agent-scan-step';
import { MobileAppStep } from '@/components/desktop/mobile-app-step';
import { markDesktopPaywallPending, markDesktopSetupDone } from '@/lib/desktop-onboarding';
import { trackOnboardingCompleted, trackScanContinued } from '@/lib/desktop-telemetry';
import { DRAG_REGION } from '@/lib/app-region';

/**
 * Post-sign-in setup: the agent scan, then the phone app.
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
  const [step, setStep] = useState<'scan' | 'mobile'>('scan');
  // Carried from the scan step so the terminal event can report what this
  // install actually ended up with.
  const installedCount = useRef(0);
  const done = useRef(false);

  const finish = useCallback(() => {
    if (done.current) return;
    done.current = true;
    markDesktopSetupDone();
    markDesktopPaywallPending();
    trackOnboardingCompleted(installedCount.current);
    router.replace('/dashboard');
  }, [router]);

  const onScanContinue = useCallback((skipped: boolean, count: number) => {
    installedCount.current = count;
    trackScanContinued(skipped);
    setStep('mobile');
  }, []);

  return (
    <div className="flex h-screen flex-col bg-background">
      {/* Frameless-window drag strip (traffic lights float over it). */}
      <div style={DRAG_REGION} className="h-11 shrink-0" />
      <div className="custom-scrollbar flex flex-1 flex-col overflow-y-auto">
        {step === 'scan' ? (
          <AgentScanStep onContinue={onScanContinue} />
        ) : (
          <MobileAppStep onContinue={finish} />
        )}
      </div>
    </div>
  );
}
