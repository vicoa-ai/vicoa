/**
 * Hands a new API key to the Vicoa CLI waiting for a browser sign-in on this
 * computer, at the local address it printed in the /cli-auth link.
 *
 * The CLI's local server sends no CORS headers, so the call is `no-cors` and
 * its response is opaque: the only outcome the page can read is whether the
 * call was answered. It resolves once the CLI's server answered, and rejects
 * when nothing listens on that port of this computer (the CLI runs on another
 * machine, or has stopped) or the browser refused the local call.
 */
export type CliConnectOutcome = 'connected' | 'unreachable';

/**
 * How long the page waits before offering an API key beside the spinner. A
 * browser that asks permission for a call to this computer holds the call open
 * until the person answers, so a slow call has not failed yet.
 */
export const CLI_CONNECT_SLOW_MS = 8000;

export function cliCallbackUrl(port: string, apiKey: string, state: string): string {
  return `http://127.0.0.1:${port}?api_key=${encodeURIComponent(apiKey)}&state=${encodeURIComponent(state)}`;
}

export async function sendKeyToLocalCli(
  callbackUrl: string,
  {
    onSlow,
    fetchImpl = fetch,
    slowMs = CLI_CONNECT_SLOW_MS,
  }: {
    onSlow: () => void;
    fetchImpl?: typeof fetch;
    slowMs?: number;
  },
): Promise<CliConnectOutcome> {
  const slowTimer = setTimeout(onSlow, slowMs);
  try {
    await fetchImpl(callbackUrl, { mode: 'no-cors' });
    return 'connected';
  } catch {
    return 'unreachable';
  } finally {
    clearTimeout(slowTimer);
  }
}
