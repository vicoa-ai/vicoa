'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { loadFailureReason, retryDelayMs, type LoadFailure } from '@/lib/load-failure';

/** Long enough to see that the click did something when the attempt fails at once. */
const MIN_BUSY_MS = 500;

export function LoadError({
  title,
  failure,
  reason = loadFailureReason(failure, navigator.onLine),
  onRetry,
}: {
  title: string;
  failure: LoadFailure;
  reason?: string;
  onRetry: () => Promise<void>;
}) {
  const [retrying, setRetrying] = useState(false);

  const retryNow = async () => {
    setRetrying(true);
    await Promise.all([onRetry(), new Promise((resolve) => setTimeout(resolve, MIN_BUSY_MS))]);
    setRetrying(false);
  };

  return (
    <div
      className="flex h-full flex-1 flex-col items-center justify-center gap-1 p-6 pb-[12vh] text-center"
      role="status"
    >
      <p className="text-sm text-foreground">{title}</p>
      {reason && <p className="text-xs text-muted-foreground">{reason}</p>}
      <Button
        variant="outline"
        size="sm"
        className="mt-3 cursor-pointer"
        disabled={retrying}
        onClick={() => void retryNow()}
      >
        {retryDelayMs(failure) === null ? 'Try again' : 'Retry now'}
      </Button>
    </div>
  );
}
