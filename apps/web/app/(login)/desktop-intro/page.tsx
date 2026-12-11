'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, ChevronLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  DESKTOP_INTRO_SLIDES,
  SlideImagePreloader,
  SlideView,
} from '@/components/onboarding/intro-slides';
import { markDesktopIntroSeen } from '@/lib/desktop-onboarding';
import {
  trackIntroCompleted,
  trackIntroStarted,
  trackIntroStepViewed,
} from '@/lib/desktop-telemetry';
import { DRAG_REGION } from '@/lib/app-region';

const SLIDES = DESKTOP_INTRO_SLIDES;

/**
 * Desktop intro — the first thing a new install shows, before sign-in.
 *
 * `DesktopAuthGate` sends a signed-out shell here while the intro flag is
 * unset, and to `/desktop-welcome` (sign-in) once it is. Both the terminal
 * action and Skip set the flag, so the intro is seen at most once per install
 * even if the user never signs in.
 *
 * Two screens from the shared deck in `intro-slides.tsx`, with no referral
 * survey (post-signup on web). The actions sit right under the content: in a
 * footer pinned to the window's corners the only button was far from the text.
 */
export default function DesktopIntroPage() {
  const router = useRouter();
  const [currentStep, setCurrentStep] = useState(0);
  const [isAnimating, setIsAnimating] = useState(false);
  const [animationDir, setAnimationDir] = useState<'forward' | 'back'>('forward');

  useEffect(() => {
    trackIntroStarted();
  }, []);

  const trackStep = useCallback((index: number) => {
    trackIntroStepViewed(index, SLIDES[index].id);
  }, []);

  const finish = useCallback(
    (skipped: boolean) => {
      markDesktopIntroSeen();
      trackIntroCompleted(skipped, currentStep + 1);
      router.replace('/desktop-welcome');
    },
    [currentStep, router]
  );

  const goNext = useCallback(() => {
    if (isAnimating) return;
    if (currentStep === SLIDES.length - 1) {
      finish(false);
      return;
    }
    setAnimationDir('forward');
    setIsAnimating(true);
    setTimeout(() => {
      const next = currentStep + 1;
      setCurrentStep(next);
      setIsAnimating(false);
      trackStep(next);
    }, 200);
  }, [currentStep, isAnimating, finish, trackStep]);

  const goBack = useCallback(() => {
    if (isAnimating || currentStep === 0) return;
    setAnimationDir('back');
    setIsAnimating(true);
    setTimeout(() => {
      const prev = currentStep - 1;
      setCurrentStep(prev);
      setIsAnimating(false);
      trackStep(prev);
    }, 200);
  }, [currentStep, isAnimating, trackStep]);

  const slide = SLIDES[currentStep];
  const isWelcome = slide.id === 'welcome';
  const isLast = currentStep === SLIDES.length - 1;

  const actions = (
    <div className="flex flex-col items-center gap-3">
      <div className="relative flex items-center">
        {/* Hangs off the button's left edge, so the button itself stays centered. */}
        {currentStep > 0 && (
          <button
            type="button"
            onClick={goBack}
            className="absolute right-full mr-2 cursor-pointer rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
            aria-label="Previous step"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        )}
        <Button onClick={goNext} className="min-w-[160px] gap-2">
          {isLast ? 'Get Started' : 'Continue'}
          {!isLast && <ArrowRight className="h-4 w-4" />}
        </Button>
      </div>
      {isWelcome && (
        <button
          type="button"
          onClick={() => finish(true)}
          className="cursor-pointer text-sm text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
        >
          Skip for now
        </button>
      )}
    </div>
  );

  return (
    <div className="flex h-screen flex-col bg-background">
      {/* Fetch every slide screenshot up front so forward/back navigation paints
          instantly instead of loading the image on arrival. */}
      <SlideImagePreloader slides={SLIDES} />

      {/* Frameless-window drag strip (traffic lights float over it). */}
      <div style={DRAG_REGION} className="h-11 shrink-0" />

      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col p-6 sm:p-8 min-h-0">
        <div
          className={cn(
            'flex flex-1 flex-col min-h-0 transition-all duration-200',
            isAnimating && animationDir === 'forward'
              ? 'opacity-0 translate-x-4'
              : isAnimating && animationDir === 'back'
              ? 'opacity-0 -translate-x-4'
              : 'opacity-100 translate-x-0'
          )}
        >
          {/* Center the slide as a group. The screenshots are landscape
              (4116×2488) and width-capped by the `max-w-5xl` column, so on a very
              tall window they can't grow to fill the height — letting the image
              box grow (`fillHeight`) would strand empty space around it and pin
              the header to the top and the description to the bottom. Instead the
              image sizes to its content and `justify-center` keeps the header,
              image, and description together with constant spacing in the middle.
              On a short window the image box still shrinks (min-h-0) so nothing
              overflows. */}
          <div
            className={cn(
              'flex w-full flex-1 flex-col min-h-0 justify-center',
              isWelcome && 'items-center text-center'
            )}
          >
            <SlideView slide={slide} size="lg" fillHeight={false} />
            {isWelcome && <div className="mt-8">{actions}</div>}
          </div>
        </div>

        {!isWelcome && <div className="mt-6 flex shrink-0 justify-center">{actions}</div>}
      </div>
    </div>
  );
}
