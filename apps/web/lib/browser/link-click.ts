import { isLoopbackUrl, isWebUrl } from '@/lib/browser/address';
import type { LinkTarget } from '@/lib/link-target-pref';

type Click = Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

export function belongsInTab(url: string, target: LinkTarget): boolean {
  return isWebUrl(url) && (target === 'vicoa' || isLoopbackUrl(url));
}

export function opensInTab(click: Click, url: string, target: LinkTarget, mac: boolean): boolean {
  if (!isWebUrl(url) || click.button !== 0 || click.shiftKey || click.altKey) return false;
  const [swap, other] = mac ? [click.metaKey, click.ctrlKey] : [click.ctrlKey, click.metaKey];
  return !other && belongsInTab(url, target) !== swap;
}
