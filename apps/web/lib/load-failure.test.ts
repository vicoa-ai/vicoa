import { describe, expect, it } from 'vitest';
import {
  loadFailureReason,
  recordLoadFailure,
  retryDelayMs,
  shouldShowLoadFailure,
  type LoadFailure,
} from './load-failure';

const httpError = (status: number, detail?: string) =>
  Object.assign(new Error(detail ?? `Backend API error: ${status}`), { status, detail });
const noAnswer = new TypeError('Failed to fetch');

function failTimes(error: unknown, times: number, attemptMs = 0): LoadFailure {
  let now = 0;
  let failure = recordLoadFailure(null, { error, startedAt: now, failedAt: (now += attemptMs) });
  for (let i = 1; i < times; i += 1) {
    now += retryDelayMs(failure) ?? 0;
    failure = recordLoadFailure(failure, { error, startedAt: now, failedAt: (now += attemptMs) });
  }
  return failure;
}

describe('retryDelayMs', () => {
  it('retries quickly at first, then steadily', () => {
    const delays = [1, 2, 3, 4, 20].map((times) => retryDelayMs(failTimes(httpError(503), times)));
    expect(delays).toEqual([1_000, 2_000, 4_000, 10_000, 10_000]);
  });

  it.each([408, 429, 500, 502, 503, 504])('retries a %i', (status) => {
    expect(retryDelayMs(failTimes(httpError(status), 1))).not.toBeNull();
  });

  it('retries a request that got no answer', () => {
    expect(retryDelayMs(failTimes(noAnswer, 1))).not.toBeNull();
  });

  it.each([400, 401, 403, 422])('does not retry a %i', (status) => {
    expect(retryDelayMs(failTimes(httpError(status), 1))).toBeNull();
  });
});

describe('shouldShowLoadFailure', () => {
  it('stays quiet until the quick retries are used up', () => {
    const shown = [1, 2, 3, 4].map((times) => shouldShowLoadFailure(failTimes(httpError(503), times)));
    expect(shown).toEqual([false, false, false, true]);
  });

  it('shows sooner when each attempt takes long to fail', () => {
    expect(shouldShowLoadFailure(failTimes(httpError(503), 1, 10_000))).toBe(true);
  });

  it('shows a refusal at once', () => {
    expect(shouldShowLoadFailure(failTimes(httpError(403), 1))).toBe(true);
  });
});

describe('loadFailureReason', () => {
  it('never repeats what the server said about its own failure', () => {
    const failure = failTimes(httpError(500, 'Internal server error: psycopg2.OperationalError'), 4);
    expect(loadFailureReason(failure, true)).toBe('Service temporarily unavailable. Retrying…');
  });

  it('names the connection only when the browser is offline and nothing answered', () => {
    expect(loadFailureReason(failTimes(noAnswer, 4), false)).toBe('No internet connection. Retrying…');
    expect(loadFailureReason(failTimes(noAnswer, 4), true)).toBe('Service temporarily unavailable. Retrying…');
    expect(loadFailureReason(failTimes(httpError(503), 4), false)).toBe('Service temporarily unavailable. Retrying…');
  });

  it('gives the written reason for a refusal, and none for an unknown error', () => {
    expect(loadFailureReason(failTimes(httpError(403, 'Not allowed'), 1), true)).toBe('Not allowed');
    expect(loadFailureReason(failTimes(new Error('boom'), 1), true)).toBeUndefined();
  });
});
