import { hostLabel, isLoopbackUrl } from './address';

export type PageFailure =
  | { kind: 'not-running'; title: string }
  | { kind: 'failed'; title: string; reason: string }
  | { kind: 'crashed'; title: string };

// Chromium's net errors: net/base/net_error_list.h.
const CONNECTION_REFUSED = -102;

const REASONS: Record<number, string> = {
  [-7]: 'It took too long to answer.',
  [-21]: 'The network changed while it was loading.',
  [-100]: 'It closed the connection.',
  [-101]: 'It closed the connection.',
  [CONNECTION_REFUSED]: 'It refused the connection.',
  [-104]: 'It refused the connection.',
  [-105]: "There is no site at this address.",
  [-106]: "You're offline.",
  [-109]: "It can't be reached from this network.",
  [-118]: 'It took too long to answer.',
  [-137]: "There is no site at this address.",
  [-310]: 'It keeps redirecting back to itself.',
  [-324]: 'It closed the connection without sending anything.',
};

function reasonFor(code: number, name: string): string {
  if (code <= -200 && code > -300) return `Its certificate isn't valid (${name}).`;
  return REASONS[code] ?? `The page didn't load (${name}).`;
}

export function pageFailure(code: number, name: string, url: string): PageFailure {
  const host = hostLabel(url);
  if (code === CONNECTION_REFUSED && isLoopbackUrl(url)) {
    return { kind: 'not-running', title: `Nothing is running at ${host}` };
  }
  return { kind: 'failed', title: `Couldn't open ${host}`, reason: reasonFor(code, name) };
}
