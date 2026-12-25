import { refusalReason } from '@/lib/backend-api';

const QUICK_RETRY_DELAYS_MS = [1_000, 2_000, 4_000];
const STEADY_RETRY_DELAY_MS = 10_000;
/** Attempts that are slow to fail reach this before the quick retries run out. */
const QUIET_MS = 8_000;

export interface LoadFailure {
  error: unknown;
  attempts: number;
  firstStartedAt: number;
  lastFailedAt: number;
}

export function recordLoadFailure(
  previous: LoadFailure | null,
  latest: { error: unknown; startedAt: number; failedAt: number },
): LoadFailure {
  return {
    error: latest.error,
    attempts: (previous?.attempts ?? 0) + 1,
    firstStartedAt: previous?.firstStartedAt ?? latest.startedAt,
    lastFailedAt: latest.failedAt,
  };
}

/** `fetch` rejects with a TypeError when no answer came back at all. */
function gotNoAnswer(error: unknown): boolean {
  return error instanceof TypeError;
}

function mayPassOnItsOwn(error: unknown): boolean {
  if (gotNoAnswer(error)) return true;
  if (!(error instanceof Error) || !('status' in error) || typeof error.status !== 'number') return false;
  return error.status >= 500 || error.status === 408 || error.status === 429;
}

export function retryDelayMs({ error, attempts }: LoadFailure): number | null {
  if (!mayPassOnItsOwn(error)) return null;
  return QUICK_RETRY_DELAYS_MS[attempts - 1] ?? STEADY_RETRY_DELAY_MS;
}

/** False while a short interruption may still pass unnoticed. */
export function shouldShowLoadFailure(failure: LoadFailure): boolean {
  return (
    retryDelayMs(failure) === null ||
    failure.attempts > QUICK_RETRY_DELAYS_MS.length ||
    failure.lastFailedAt - failure.firstStartedAt >= QUIET_MS
  );
}

export function loadFailureReason(failure: LoadFailure, online: boolean): string | undefined {
  if (retryDelayMs(failure) === null) return refusalReason(failure.error);
  if (!online && gotNoAnswer(failure.error)) return 'No internet connection. Retrying…';
  return 'Service temporarily unavailable. Retrying…';
}
