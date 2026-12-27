'use client';

import { useState, useEffect, useCallback, useRef, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { StepTransition, useStepSlide } from '@/components/ui/step-transition';
import { useLeaveAnimation } from '@/lib/hooks/use-leave-animation';
import { cn } from '@/lib/utils';
import {
  ArrowRight,
  ChevronLeft,
  X,
} from 'lucide-react';
import posthog from 'posthog-js';
import {
  FIRST_RUN_SLIDES,
  INTRO_SLIDES,
  SlideImagePreloader,
  SlideView,
  StepDots,
} from '@/components/onboarding/intro-slides';

export const ONBOARDING_KEY = 'vicoa_onboarding_v1_completed';

export function OnboardingModal({ forceShow, onClose, isOnboard = true }: { forceShow?: boolean; onClose?: () => void; isOnboard?: boolean } = {}) {
  const [visible, setVisible] = useState(false);
  const [currentStep, setCurrentStep] = useState(0);
  const slide = useStepSlide(currentStep);
  const steps = isOnboard ? FIRST_RUN_SLIDES : INTRO_SLIDES;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);

    // Skip if cli-auth flow is in progress
    const isCLIAuthPending =
      sessionStorage.getItem('vicoa_cli_auth_pending') === 'true' ||
      params.get('from') === 'cli-auth';
    if (isCLIAuthPending) return;

    const isNewUser = params.get('new_user') === '1';
    const hasOnboardingFlag = sessionStorage.getItem('vicoa_show_onboarding') === 'true';
    const completed = localStorage.getItem(ONBOARDING_KEY);

    if (isNewUser) {
      sessionStorage.setItem('vicoa_show_onboarding', 'true');
      params.delete('new_user');
      const newSearch = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (newSearch ? '?' + newSearch : ''));
    }

    if (forceShow || ((isNewUser || hasOnboardingFlag) && !completed)) {
      setVisible(true);
      posthog.capture('onboarding_started', { source: forceShow ? 'settings_replay' : 'first_visit' });
    }
  }, []);

  const complete = useCallback(
    (skipped: boolean) => {
      localStorage.setItem(ONBOARDING_KEY, 'true');
      sessionStorage.removeItem('vicoa_show_onboarding');
      setVisible(false);
      onClose?.();
      posthog.capture('onboarding_completed', { skipped, steps_completed: currentStep + 1 });
    },
    [currentStep, onClose]
  );

  const trackStep = useCallback(
    (index: number) => {
      posthog.capture('onboarding_step_viewed', { step_index: index, step_id: steps[index].id });
    },
    [steps]
  );

  const goNext = useCallback(() => {
    if (slide.leaving) return;
    if (currentStep === steps.length - 1) {
      complete(false);
      return;
    }
    const next = currentStep + 1;
    setCurrentStep(next);
    trackStep(next);
  }, [currentStep, slide.leaving, steps, complete, trackStep]);

  const goBack = useCallback(() => {
    if (slide.leaving || currentStep === 0) return;
    const prev = currentStep - 1;
    setCurrentStep(prev);
    trackStep(prev);
  }, [currentStep, slide.leaving, trackStep]);

  if (!visible) return null;

  const isLast = currentStep === steps.length - 1;
  const shownStep = steps[slide.shown];
  const isWelcome = shownStep.id === 'welcome';
  const shownIsLast = slide.shown === steps.length - 1;

  return (
    <OnboardingLayer>
      {/* Fetch every slide screenshot up front so forward/back navigation paints
          instantly instead of loading the image on arrival (matches the desktop
          intro). */}
      <SlideImagePreloader slides={steps} />

      {/* Card */}
      <div className="motion-dialog relative w-full max-w-3xl mx-4 bg-card border border-border/60 rounded-2xl shadow-2xl overflow-hidden flex flex-col" style={{ height: 'min(680px, 90vh)' }}>
        {/* Close button — shown only in tour mode (not onboarding) */}
        {!isOnboard && (
          <button
            type="button"
            onClick={() => complete(true)}
            className="absolute top-4 right-4 z-10 cursor-pointer text-muted-foreground hover:text-foreground transition-colors p-1 rounded-md hover:bg-muted/50"
            aria-label="Close tour"
          >
            <X className="h-4 w-4" />
          </button>
        )}

        {!isOnboard && (
          <div className="h-0.5 bg-border/40 w-full">
            <div
              className="h-full bg-primary transition-[width] duration-500"
              style={{ width: `${((currentStep + 1) / steps.length) * 100}%` }}
            />
          </div>
        )}

        <div className="p-6 sm:p-8 flex flex-col flex-1 min-h-0">
          <StepTransition slide={slide} className="flex-1 flex flex-col min-h-0">
            <div className={cn(
              'flex-1 flex flex-col min-h-0',
              isOnboard && 'justify-center',
              isWelcome && 'motion-stagger items-center justify-center text-center'
            )}>
              <SlideView slide={shownStep} fillHeight={!isOnboard} />
              {/* Here rather than in a footer, so the button stays near the text. */}
              {isOnboard && (
                <div className="mt-8 flex shrink-0 flex-col items-center gap-3">
                  <Button onClick={goNext} className="min-w-[160px] gap-2">
                    {shownIsLast ? 'Get Started' : 'Continue'}
                    {!shownIsLast && <ArrowRight className="h-4 w-4" />}
                  </Button>
                  {isWelcome && (
                    <button
                      type="button"
                      onClick={() => complete(true)}
                      className="cursor-pointer text-sm text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
                    >
                      Skip for now
                    </button>
                  )}
                </div>
              )}
            </div>
          </StepTransition>

          {!isOnboard && (
            <div className="mt-6 shrink-0 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                {currentStep > 0 && (
                  <button
                    type="button"
                    onClick={goBack}
                    className="cursor-pointer text-muted-foreground hover:text-foreground transition-colors p-1.5 rounded-md hover:bg-muted/50"
                    aria-label="Previous step"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                )}
                <StepDots total={steps.length} current={currentStep} onSelect={(i) => { setCurrentStep(i); trackStep(i); }} />
              </div>

              <Button onClick={goNext} className="gap-2 min-w-[120px]">
                {isLast ? 'Get Started' : 'Next'}
                {!isLast && <ArrowRight className="h-4 w-4" />}
              </Button>
            </div>
          )}
        </div>
      </div>
    </OnboardingLayer>
  );
}

/** Its own component, so that finishing the tour plays its exit. */
function OnboardingLayer({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLeaveAnimation(ref);
  return (
    <div
      ref={ref}
      className="motion-backdrop fixed inset-0 z-[200] flex items-center justify-center bg-background/60 backdrop-blur-md"
    >
      {children}
    </div>
  );
}
