import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLI_CONNECT_SLOW_MS, cliCallbackUrl, sendKeyToLocalCli } from './cli-connect';

type Call = { url: string; init: RequestInit | undefined };

/** A fetch whose single call the test answers, or leaves hanging. */
function controlledFetch() {
  const calls: Call[] = [];
  let resolveCall: (value: Response) => void = () => {};
  let rejectCall: (reason: unknown) => void = () => {};
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Promise<Response>((resolve, reject) => {
      resolveCall = resolve;
      rejectCall = reject;
    });
  }) as typeof fetch;
  return {
    fetchImpl,
    calls,
    // What a no-cors call resolves with once the server answered, whatever its status.
    answer: () => resolveCall(new Response(null, { status: 200 })),
    fail: () => rejectCall(new TypeError('Failed to fetch')),
  };
}

async function outcomeOf(promise: Promise<string>): Promise<string | 'still pending'> {
  return Promise.race([promise, Promise.resolve('still pending' as const)]);
}

describe('sendKeyToLocalCli', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const CALLBACK = 'http://127.0.0.1:5000?api_key=k&state=s';

  it('calls the CLI once, no-cors, at the callback address', async () => {
    const f = controlledFetch();
    const pending = sendKeyToLocalCli(CALLBACK, { onSlow: () => {}, fetchImpl: f.fetchImpl });
    f.answer();
    await pending;
    expect(f.calls).toEqual([{ url: CALLBACK, init: { mode: 'no-cors' } }]);
  });

  it('is connected when the CLI answers', async () => {
    const f = controlledFetch();
    const onSlow = vi.fn();
    const pending = sendKeyToLocalCli(CALLBACK, { onSlow, fetchImpl: f.fetchImpl });
    await vi.advanceTimersByTimeAsync(300);
    f.answer();
    expect(await pending).toBe('connected');
    await vi.advanceTimersByTimeAsync(CLI_CONNECT_SLOW_MS * 2);
    expect(onSlow).not.toHaveBeenCalled();
  });

  it('is unreachable when the call is rejected, never connected', async () => {
    const f = controlledFetch();
    const onSlow = vi.fn();
    const pending = sendKeyToLocalCli(CALLBACK, { onSlow, fetchImpl: f.fetchImpl });
    f.fail();
    expect(await pending).toBe('unreachable');
    await vi.advanceTimersByTimeAsync(CLI_CONNECT_SLOW_MS * 2);
    expect(onSlow).not.toHaveBeenCalled();
  });

  it('says slow once past the hint delay and claims nothing, then connected when the CLI answers', async () => {
    const f = controlledFetch();
    const onSlow = vi.fn();
    const pending = sendKeyToLocalCli(CALLBACK, { onSlow, fetchImpl: f.fetchImpl });

    await vi.advanceTimersByTimeAsync(CLI_CONNECT_SLOW_MS - 1);
    expect(onSlow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onSlow).toHaveBeenCalledTimes(1);
    expect(await outcomeOf(pending)).toBe('still pending');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(await outcomeOf(pending)).toBe('still pending');
    f.answer();
    expect(await pending).toBe('connected');
    expect(onSlow).toHaveBeenCalledTimes(1);
  });

  it('says slow, then unreachable when the call is finally rejected', async () => {
    const f = controlledFetch();
    const onSlow = vi.fn();
    const pending = sendKeyToLocalCli(CALLBACK, { onSlow, fetchImpl: f.fetchImpl });
    await vi.advanceTimersByTimeAsync(CLI_CONNECT_SLOW_MS + 30_000);
    expect(onSlow).toHaveBeenCalledTimes(1);
    f.fail();
    expect(await pending).toBe('unreachable');
  });

  it('takes the hint delay from the option', async () => {
    const f = controlledFetch();
    const onSlow = vi.fn();
    void sendKeyToLocalCli(CALLBACK, { onSlow, fetchImpl: f.fetchImpl, slowMs: 50 });
    await vi.advanceTimersByTimeAsync(50);
    expect(onSlow).toHaveBeenCalledTimes(1);
    f.answer();
  });
});

describe('cliCallbackUrl', () => {
  it('addresses the CLI on this computer and encodes the key and state', () => {
    expect(cliCallbackUrl('5000', 'a+b/c=', 's &t')).toBe(
      'http://127.0.0.1:5000?api_key=a%2Bb%2Fc%3D&state=s%20%26t',
    );
  });
});
