'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AgentScanStep } from '@/components/desktop/agent-scan-step';
import { CustomizeLookStep } from '@/components/desktop/customize-look-step';
import { ImportSessionsStep } from '@/components/desktop/import-sessions-step';
import { hasSavedTheme } from '@/components/theme-provider';
import { StepTransition, useStepSlide } from '@/components/ui/step-transition';
import { markDesktopPaywallPending, markDesktopSetupDone } from '@/lib/desktop-onboarding';
import {
  trackImportHidden,
  trackOnboardingCompleted,
  trackScanContinued,
} from '@/lib/desktop-telemetry';
import { DRAG_REGION } from '@/lib/app-region';
import type { MachineSummary } from '@/lib/backend-api';
import { loadImportOffer, offerWithin, type ImportOffer } from '@/lib/import-offer';
import type { ImportableProject } from '@/lib/session-import';

type SetupStep = 'look' | 'scan' | 'import';

/** A list that is ready by now moves on without the button flashing a spinner. */
const SPINNER_AFTER_MS = 200;

function SetupSteps({ first, onDone }: { first: SetupStep; onDone: () => void }) {
  const [step, setStep] = useState(first);
  const [projects, setProjects] = useState<ImportableProject[]>([]);
  const [waiting, setWaiting] = useState(false);
  const offer = useRef<{ machineId: string; read: Promise<ImportOffer> } | null>(null);
  const leftScan = useRef(false);
  const installed = useRef(0);
  const slide = useStepSlide(step);

  const readOffer = useCallback((machine: MachineSummary) => {
    if (offer.current?.machineId === machine.machine_id) return;
    offer.current = { machineId: machine.machine_id, read: loadImportOffer(machine) };
  }, []);

  const finish = () => {
    trackOnboardingCompleted(installed.current);
    onDone();
  };

  const onScanContinue = async (skipped: boolean, installedCount: number) => {
    if (leftScan.current) return;
    leftScan.current = true;
    installed.current = installedCount;
    trackScanContinued(skipped);
    // Set here rather than on the way out: quitting the app at the import step
    // must not bring the whole setup back.
    markDesktopSetupDone();
    markDesktopPaywallPending();
    const spinner = setTimeout(() => setWaiting(true), SPINNER_AFTER_MS);
    const found: ImportOffer =
      installedCount > 0 && offer.current
        ? await offerWithin(offer.current.read)
        : { hidden: 'no_agent' };
    clearTimeout(spinner);
    if ('hidden' in found) {
      trackImportHidden(found.hidden);
      finish();
      return;
    }
    setProjects(found.projects);
    setStep('import');
  };

  return (
    <div className="motion-fade-in flex min-h-0 flex-1 flex-col">
      <StepTransition slide={slide} className="flex min-h-0 flex-1 flex-col">
        {slide.shown === 'look' ? (
          <CustomizeLookStep onContinue={() => setStep('scan')} />
        ) : slide.shown === 'scan' ? (
          <AgentScanStep continuing={waiting} onAgentsFound={readOffer} onContinue={onScanContinue} />
        ) : (
          <ImportSessionsStep projects={projects} onDone={finish} />
        )}
      </StepTransition>
    </div>
  );
}

/**
 * Post-sign-in setup: a color scheme, the agent scan (second, because the daemon
 * is still starting right after sign-in), then the past sessions found on this
 * computer, if any.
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
 * Every exit goes straight to New Session: going through `/dashboard`, which
 * redirects there, ends in a page load that would drop the import that has just
 * started.
 */
export default function DesktopSetupPage() {
  const router = useRouter();
  const [firstStep, setFirstStep] = useState<SetupStep | null>(null);

  useEffect(() => {
    setFirstStep(hasSavedTheme() ? 'scan' : 'look');
  }, []);

  return (
    <div className="flex h-screen flex-col bg-background">
      {/* Frameless-window drag strip (traffic lights float over it). */}
      <div style={DRAG_REGION} className="h-11 shrink-0" />
      <div className="custom-scrollbar flex flex-1 flex-col overflow-y-auto overflow-x-hidden">
        {firstStep && <SetupSteps first={firstStep} onDone={() => router.replace('/dashboard/sessions/new')} />}
      </div>
    </div>
  );
}
