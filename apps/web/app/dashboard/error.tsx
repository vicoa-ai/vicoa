'use client';

import { useEffect } from 'react';
import { RotateCw } from 'lucide-react';
import posthog from 'posthog-js';
import { Button } from '@/components/ui/button';
import { OpenSidebarButton } from '@/components/dashboard/page-header-lead';
import { retryAfterError } from '@/lib/chunk-load-error';
import { errorScreenCopy } from '@/lib/old-browser';
import { getDesktopTelemetryConfig } from '@/lib/runtime-config';

/**
 * Error boundary for the authenticated dashboard segment (`/dashboard/*`). This
 * is where the desktop app lands after sign-in + paywall, and where the reported
 * Windows "blank main page" surfaces. A throw here used to bubble to nothing and
 * paint white; now it shows a recoverable card and reports the error to PostHog
 * with the desktop runtime config (minus the daemon nonce) so a Windows-only
 * failure is diagnosable.
 *
 * (A pure client-segment HANG — an empty Suspense fallback that never resolves —
 * is not a throw and won't reach here; that path is addressed by the visible
 * loader in sessions/new/page.tsx and the renderer.log capture in the shell.)
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    try {
      posthog.capture('desktop_render_error', {
        boundary: 'dashboard',
        message: error?.message,
        digest: error?.digest,
        stack: error?.stack?.slice(0, 2000),
        pathname: typeof window !== 'undefined' ? window.location?.pathname : undefined,
        // Redacted: the raw config carries the daemon nonce.
        desktop_config: getDesktopTelemetryConfig() ?? undefined,
      });
    } catch {
      // never let error reporting throw from an error boundary
    }
  }, [error]);

  const { title, body } = errorScreenCopy('This screen failed to load.');

  return (
    <div className="relative flex h-screen w-full flex-col items-center justify-center gap-4 bg-background px-6 text-center">
      <OpenSidebarButton className="absolute left-2 top-2" />
      <h1 className="text-xl font-semibold text-foreground">{title}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        {body}
      </p>
      <Button onClick={() => retryAfterError(error, reset)} className="gap-2">
        <RotateCw className="h-4 w-4" />
        Reload
      </Button>
    </div>
  );
}
