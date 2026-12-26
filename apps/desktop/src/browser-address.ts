/** Pure helpers of browser-tabs.ts, apart from Electron so check.ts can run them. */

export interface Chord {
  code: string;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function isPageUrl(url: string): boolean {
  if (url === 'about:blank') return true;
  const protocol = parse(url)?.protocol;
  return protocol === 'http:' || protocol === 'https:';
}

export function isContactUrl(url: string): boolean {
  const protocol = parse(url)?.protocol;
  return protocol === 'mailto:' || protocol === 'tel:';
}

export function isLoopbackHost(host: string): boolean {
  return /^(?:localhost|.+\.localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i.test(host);
}

export function loopbackEndpoint(url: string): { host: string; port: number } | null {
  const parsed = parse(url);
  if (parsed === null || !isPageUrl(url) || !isLoopbackHost(parsed.hostname)) return null;
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  return {
    host: /\.localhost$/i.test(host) ? 'localhost' : host,
    port: parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port),
  };
}

/** Electron's user agent without the app's name and Electron's: sites turn
 *  browsers they don't know away. */
export function browserUserAgent(userAgent: string): string {
  return userAgent.replace(/ (?!AppleWebKit\/|Chrome\/|Safari\/)[A-Za-z][\w.-]*\/\S+/g, '');
}

export function parseChords(raw: unknown): Chord[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: unknown): Chord[] => {
    if (typeof item !== 'object' || item === null || !('code' in item) || typeof item.code !== 'string') return [];
    const pressed = (name: string): boolean => Reflect.get(item, name) === true;
    return [
      { code: item.code, meta: pressed('meta'), ctrl: pressed('ctrl'), alt: pressed('alt'), shift: pressed('shift') },
    ];
  });
}
