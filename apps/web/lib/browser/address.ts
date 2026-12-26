const SEARCH_URL = 'https://www.google.com/search?q=';
const LOOPBACK_HOST = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$/i;
const HOST_WITH_PORT = /^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+):\d{1,5}(?=$|[/?#])/i;
const PRIVATE_HOST = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)|\.local$/i;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DOMAIN = /^(?:[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)\.?$/i;

function webUrl(text: string): URL | null {
  try {
    const url = new URL(text);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname ? url : null;
  } catch {
    return null;
  }
}

function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOST.test(host);
}

export function isWebUrl(url: string): boolean {
  return webUrl(url) !== null;
}

export function isLoopbackUrl(url: string): boolean {
  const parsed = webUrl(url);
  return parsed !== null && isLoopbackHost(parsed.hostname);
}

/** `0.0.0.0` and `[::]` are what a server prints when it listens everywhere;
 *  neither is an address every system can open. */
function openable(url: URL): string {
  if (url.hostname === '0.0.0.0' || url.hostname === '[::]') url.hostname = 'localhost';
  return url.href;
}

function hostOf(text: string): string {
  const bracket = /^\[[^\]]*\]/.exec(text);
  return bracket ? bracket[0] : (text.split(/[:/?#]/, 1)[0] ?? '');
}

export function parseAddress(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  const search = SEARCH_URL + encodeURIComponent(text);
  if (/^https?:\/\//i.test(text)) {
    const url = webUrl(text);
    return url ? openable(url) : search;
  }
  if (/\s/.test(text)) return search;

  const port = /^:?(\d{2,5})(?=$|[/?#])/.exec(text);
  if (port && Number(port[1]) <= 65535) {
    return webUrl(`http://localhost:${text.replace(/^:/, '')}`)?.href ?? search;
  }

  const host = hostOf(text);
  const plain = isLoopbackHost(host) || PRIVATE_HOST.test(host) || IPV4.test(host);
  if (!plain && !DOMAIN.test(host) && !HOST_WITH_PORT.test(text)) return search;
  const secure = !plain && !HOST_WITH_PORT.test(text);
  const url = webUrl(`${secure ? 'https' : 'http'}://${text}`);
  return url ? openable(url) : search;
}

export function displayAddress(url: string): string {
  const parsed = webUrl(url);
  if (!parsed) return url;
  const bare = url.replace(/^https?:\/\//i, '');
  return parsed.pathname === '/' && !parsed.search && !parsed.hash ? bare.replace(/\/$/, '') : bare;
}

export function hostLabel(url: string): string {
  return webUrl(url)?.host ?? url;
}

export function sameOrigin(a: string, b: string): boolean {
  const first = webUrl(a);
  return first !== null && first.origin === webUrl(b)?.origin;
}

/** A bare `localhost` is usually the word, not a page. */
export function inlineLoopbackUrl(text: string): string | null {
  if (/\s/.test(text)) return null;
  if (!/^https?:\/\//i.test(text) && !HOST_WITH_PORT.test(text)) return null;
  const url = parseAddress(text);
  return url && isLoopbackUrl(url) ? url : null;
}

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

export function nextZoom(zoom: number, way: 'in' | 'out'): number {
  const near = 0.005;
  const next =
    way === 'in' ? ZOOM_STEPS.find((step) => step > zoom + near) : ZOOM_STEPS.findLast((step) => step < zoom - near);
  return next ?? zoom;
}
