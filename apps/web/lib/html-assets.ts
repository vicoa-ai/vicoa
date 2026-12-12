// An HTML file previewed beside the chat is given to its frame as text, with
// no URL to resolve `report.css` or `shots/home.png` against. So before it is
// shown, the stylesheets, scripts and images it names beside it are read from
// the machine and written into the page itself.

import { imageMimeType } from '@/components/files-git-panel/file-icon';

export type AssetBody = { text: string } | { dataUrl: string };

export interface InlinedPage {
  html: string;
  /** The `src`/`href` values, as written, that couldn't be read. */
  missing: string[];
}

/**
 * The project-relative path a page at `pagePath` means by `ref`, or null when
 * `ref` isn't a file beside the page.
 */
export function localAssetPath(pagePath: string, ref: string): string | null {
  const trimmed = ref.trim();
  if (!trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed) || /^[/\\#]/.test(trimmed)) return null;
  let clean = trimmed.replace(/[?#].*$/, '');
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // A stray `%` that isn't an escape: the name is as written.
  }
  const parts = pagePath.split('/').slice(0, -1);
  for (const segment of clean.split(/[\\/]/)) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.length > 0 ? parts.join('/') : null;
}

export function imageDataUrl(path: string, body: { base64: string } | { text: string }): string | null {
  const mime = imageMimeType(path);
  if (!mime) return null;
  if ('base64' in body) return `data:${mime};base64,${body.base64}`;
  return mime === 'image/svg+xml' ? `data:${mime};charset=utf-8,${encodeURIComponent(body.text)}` : null;
}

/** Script or style text, safe to sit inside its element: the serializer
 *  writes it raw, so a `</script>` in it would end the element early. */
export function rawTextSafe(text: string, tag: 'script' | 'style'): string {
  return text.replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1');
}

/**
 * `html` with the stylesheets, scripts and images it loads from beside
 * `pagePath` written in. `read` gets a project-relative path and resolves to
 * null when the file can't be shown (missing, too large, outside the project).
 * Browser only: it parses with DOMParser.
 */
export async function inlineLocalAssets(
  html: string,
  pagePath: string,
  read: (path: string) => Promise<AssetBody | null>,
): Promise<InlinedPage> {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const reads = new Map<string, Promise<AssetBody | null>>();
  const missing = new Set<string>();
  const jobs: Promise<void>[] = [];
  /** `apply` says false when the file isn't the kind the element takes. */
  const each = (selector: string, attr: string, apply: (el: Element, body: AssetBody) => boolean) => {
    doc.querySelectorAll(selector).forEach((el) => {
      const ref = el.getAttribute(attr) ?? '';
      const path = localAssetPath(pagePath, ref);
      if (!path) return;
      let pending = reads.get(path);
      if (!pending) {
        pending = read(path).catch(() => null);
        reads.set(path, pending);
      }
      jobs.push(
        pending.then((body) => {
          if (!body || !apply(el, body)) missing.add(ref);
        }),
      );
    });
  };
  each('link[rel~="stylesheet" i][href]', 'href', (link, body) => {
    if (!('text' in body)) return false;
    const style = doc.createElement('style');
    const media = link.getAttribute('media');
    if (media) style.setAttribute('media', media);
    style.textContent = rawTextSafe(body.text, 'style');
    link.replaceWith(style);
    return true;
  });
  each('script[src]', 'src', (script, body) => {
    if (!('text' in body)) return false;
    script.removeAttribute('src');
    script.textContent = rawTextSafe(body.text, 'script');
    return true;
  });
  each('img[src]', 'src', (img, body) => {
    if (!('dataUrl' in body)) return false;
    img.setAttribute('src', body.dataUrl);
    return true;
  });
  if (jobs.length === 0) return { html, missing: [] };
  await Promise.all(jobs);

  const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>\n` : '';
  return { html: doctype + doc.documentElement.outerHTML, missing: [...missing] };
}
