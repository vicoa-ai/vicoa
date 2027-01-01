'use client';

import { useEffect } from 'react';
import posthog from 'posthog-js';
import { retryAfterError } from '@/lib/chunk-load-error';
import { errorScreenCopy } from '@/lib/old-browser';
import { getDesktopTelemetryConfig } from '@/lib/runtime-config';

/**
 * Last-resort error boundary. `global-error.tsx` replaces the root layout, so it
 * catches errors thrown in the root layout itself (or anything not caught by a
 * nearer `error.tsx`). Before this existed there were NO error boundaries in the
 * app at all, so any uncaught render error painted a blank white window — the
 * desktop app's worst failure mode, since a packaged build has no console.
 *
 * It renders its own <html>/<body> (the layout is bypassed) and, on desktop,
 * reports the error to PostHog with the runtime config snapshot (minus the daemon
 * nonce) so a Windows-only failure is diagnosable without a local repro.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    try {
      posthog.capture('desktop_render_error', {
        boundary: 'global',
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

  const { title, body } = errorScreenCopy('The app hit an unexpected error.');

  return (
    <html lang="en" className="dark">
      <body
        style={{ background: '#171717', color: '#ededed' }}
        className="min-h-[100dvh] bg-background text-foreground"
      >
        <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 px-6 text-center">
          <h1 className="text-xl font-semibold">{title}</h1>
          <p className="max-w-sm text-sm text-muted-foreground">
            {body}
          </p>
          <button
            type="button"
            onClick={() => retryAfterError(error, reset)}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
            style={{ background: '#ededed', color: '#171717' }}
          >
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}
