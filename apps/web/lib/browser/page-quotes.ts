/** The first line of each quote is also its chip's label (annotation-chips.tsx). */

import { hostLabel, isLoopbackUrl } from '@/lib/browser/address';
import type { PageError, PickedElement } from '@/lib/desktop-browser';

/** The query or hash of a page that isn't on this computer may hold a sign-in
 *  token. */
function pageAddress(url: string): string {
  return isLoopbackUrl(url) ? url : url.replace(/[?#].*$/, '');
}

export function elementQuote(url: string, element: PickedElement): string {
  const { tag, label, components, source, selector, html, css, width, height } = element;
  const lines: [string, string | null][] = [
    ['Page', pageAddress(url)],
    ['Component', components.join(', in ') || null],
    ['Source', source],
    ['Selector', selector || null],
    ['Size', `${width} × ${height} px`],
    ['CSS', css || null],
    ['HTML', html],
  ];
  return [
    label ? `<${tag}> "${label}"` : `<${tag}>`,
    ...lines.filter(([, value]) => value !== null).map(([name, value]) => `${name}: ${value}`),
  ].join('\n');
}

function shortPlace(at: string, url: string): string {
  const own = `${url.split('/', 3).join('/')}/`;
  return at.startsWith(own) ? at.slice(own.length) : at;
}

export function errorsQuote(url: string, errors: PageError[]): string {
  const title = errors.length === 1 ? 'Console error' : `${errors.length} console errors`;
  return [
    `${title} on ${hostLabel(url)}`,
    `Page: ${pageAddress(url)}`,
    ...errors.map(({ text, at, count }) => {
      const times = count > 1 ? ` (${count} times)` : '';
      return `${text}${times}${at ? `\n  at ${shortPlace(at, url)}` : ''}`;
    }),
  ].join('\n');
}
