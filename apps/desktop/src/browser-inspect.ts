/**
 * `locate`, `describe`, `read` and `readComponents` run in the page, sent as
 * their source text: each can use its parameters, the page's globals and
 * `locate`, and nothing else of this file.
 */
import type { WebContents } from 'electron';

/** A point as a fraction of the page's view, and how many parents up from the
 *  element there. */
export interface Spot {
  x: number;
  y: number;
  up: number;
}

/** Fractions of the page's view. */
export interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ElementOutline {
  tag: string;
  /** In the page's pixels. */
  width: number;
  height: number;
  area: Area;
  /** `Spot.up`, no further than there are parents. */
  up: number;
}

export interface ElementOrigin {
  /** The closest first. */
  components: string[];
  source: string | null;
}

export interface PickedElement extends ElementOutline, ElementOrigin {
  label: string;
  selector: string;
  html: string;
  css: string;
}

/** Any world but the page's own (0) and Electron's (999): what the page did to
 *  its prototypes and globals doesn't reach it. */
const ISOLATED_WORLD = 1000;
const MAX_COMPONENTS = 4;

function locate(spot: Spot): { el: Element; left: number; top: number; up: number } | null {
  const ICON_MAX_PX = 48;
  let x = spot.x * innerWidth;
  let y = spot.y * innerHeight;
  let left = 0;
  let top = 0;
  let root: DocumentOrShadowRoot = document;
  let el: Element | null = null;
  const frames: { el: Element; left: number; top: number }[] = [];
  for (;;) {
    const next: Element | null = root.elementFromPoint(x, y);
    if (next === null || next === el) break;
    el = next;
    if (el.shadowRoot !== null) {
      root = el.shadowRoot;
      continue;
    }
    // Null for a page of another origin.
    const inner: unknown = Reflect.get(el, 'contentDocument');
    if (typeof inner !== 'object' || inner === null || !('elementFromPoint' in inner)) break;
    frames.push({ el, left, top });
    const frame = el.getBoundingClientRect();
    left += frame.left + el.clientLeft;
    top += frame.top + el.clientTop;
    x = spot.x * innerWidth - left;
    y = spot.y * innerHeight - top;
    root = Reflect.get(el, 'contentDocument');
  }
  if (el === null) return null;
  const svg = el.closest('svg');
  if (svg !== null && svg.getBoundingClientRect().width <= ICON_MAX_PX) el = svg;
  const isShadow = (node: Node): node is ShadowRoot => 'host' in node;
  const isPage = (node: Element): boolean => node.localName === 'body' || node.localName === 'html';
  const leaveFrame = (): boolean => {
    const frame = frames.pop();
    if (frame !== undefined) ({ el, left, top } = frame);
    return frame !== undefined;
  };
  if (isPage(el) && !leaveFrame()) return null;
  let up = 0;
  while (up < spot.up) {
    const around: Node = el.getRootNode();
    const parent: Element | null = el.parentElement ?? (isShadow(around) ? around.host : null);
    if (parent !== null && !isPage(parent)) el = parent;
    else if (!leaveFrame()) break;
    up += 1;
  }
  return { el, left, top, up };
}

function describe(spot: Spot): ElementOutline | null {
  const found = locate(spot);
  if (found === null) return null;
  const box = found.el.getBoundingClientRect();
  return {
    tag: found.el.localName,
    width: Math.round(box.width),
    height: Math.round(box.height),
    area: {
      left: (box.left + found.left) / innerWidth,
      top: (box.top + found.top) / innerHeight,
      width: box.width / innerWidth,
      height: box.height / innerHeight,
    },
    up: found.up,
  };
}

function read(spot: Spot): { label: string; selector: string; html: string; css: string } | null {
  const MAX_LABEL = 80;
  const MAX_HTML = 2_000;
  const MAX_ATTRIBUTE = 300;
  const MAX_STEPS = 8;
  const found = locate(spot);
  if (found === null) return null;
  const { el } = found;
  const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

  const words = [
    'innerText' in el ? String(el.innerText) : '',
    ...['aria-label', 'alt', 'placeholder', 'title', 'name'].map((name) => el.getAttribute(name) ?? ''),
  ].map((text) => text.replace(/\s+/g, ' ').trim());

  const steps: string[] = [];
  for (let node: Element | null = el; node !== null && steps.length < MAX_STEPS; node = node.parentElement) {
    const { id, localName, parentElement } = node;
    if (localName === 'body' || localName === 'html') break;
    if (/^[A-Za-z][\w-]*$/.test(id) && node.ownerDocument.querySelectorAll(`[id="${id}"]`).length <= 1) {
      steps.unshift(`#${id}`);
      break;
    }
    const alike = parentElement === null ? [] : [...parentElement.children].filter((other) => other.localName === localName);
    steps.unshift(alike.length > 1 ? `${localName}:nth-of-type(${alike.indexOf(node) + 1})` : localName);
  }

  // Copied into a document of its own, where custom elements don't run and
  // images don't load.
  const copy = document.implementation.createHTMLDocument('').importNode(el, true);
  for (const node of copy.querySelectorAll('script, style')) node.remove();
  for (const svg of copy.querySelectorAll('svg')) svg.replaceChildren('…');
  if (copy.localName === 'svg') copy.replaceChildren('…');
  for (const node of [copy, ...copy.querySelectorAll('*')]) {
    if (node.matches('input[type="password" i], input[type="hidden" i]')) node.removeAttribute('value');
    for (const { name, value } of [...node.attributes]) {
      if (value.length > MAX_ATTRIBUTE) node.setAttribute(name, clip(value, MAX_ATTRIBUTE));
    }
  }
  const foldBelow = (node: Element, depth: number): void => {
    if (depth === 0) {
      if (node.childNodes.length > 0) node.replaceChildren('…');
      return;
    }
    for (const child of node.children) foldBelow(child, depth - 1);
  };
  for (let depth = 6; depth >= 0 && copy.outerHTML.length > MAX_HTML; depth -= 1) foldBelow(copy, depth);

  const computed = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
  const unset = /^(?:none|normal|auto|0px|rgba\(0, 0, 0, 0\)|0px none .*)$/;
  const css = ['display', 'gap', 'padding', 'margin', 'font', 'color', 'background-color', 'border', 'border-radius', 'box-shadow']
    .map((name) => [name, computed.getPropertyValue(name)] as const)
    .filter(([, value]) => value !== '' && !unset.test(value))
    .map(([name, value]) => `${name}: ${clip(value, MAX_ATTRIBUTE)}`)
    .join('; ');

  return {
    label: clip(words.find((text) => text !== '') ?? '', MAX_LABEL),
    selector: steps.join(' > '),
    html: clip(copy.outerHTML, MAX_HTML),
    css,
  };
}

/** What a framework's development build leaves on the elements it draws. Runs
 *  in the page's own world, the only one that sees it. */
function readComponents(spot: Spot): { components: unknown[]; source: unknown } {
  const MAX_OWNERS = 12;
  const get = (value: unknown, key: string): unknown =>
    (typeof value === 'object' && value !== null) || typeof value === 'function' ? Reflect.get(value, key) : undefined;
  const nameOfType = (type: unknown): unknown =>
    get(type, 'displayName') ?? get(type, 'name') ?? get(get(type, 'render'), 'name') ?? get(get(type, 'type'), 'name');
  const place = (file: unknown, line: unknown): string | null =>
    typeof file !== 'string' ? null : typeof line === 'number' ? `${file}:${line}` : file;
  const chain = (first: unknown, name: (item: unknown) => unknown, next: (item: unknown) => unknown): unknown[] => {
    const names: unknown[] = [];
    for (let item = first; item && names.length < MAX_OWNERS; item = next(item)) names.push(name(item));
    return names;
  };

  for (let el: Element | null = locate(spot)?.el ?? null; el !== null; el = el.parentElement) {
    const vue = get(el, '__vueParentComponent');
    if (vue) {
      const nameOfVue = (item: unknown): unknown => get(get(item, 'type'), 'name') ?? get(get(item, 'type'), '__name');
      return {
        components: chain(vue, nameOfVue, (item) => get(item, 'parent')),
        source: place(get(get(vue, 'type'), '__file'), null),
      };
    }
    const svelte = get(get(el, '__svelte_meta'), 'loc');
    if (svelte) return { components: [], source: place(get(svelte, 'file'), get(svelte, 'line')) };

    const key = Object.keys(el).find((name) => /^__react(?:Fiber|InternalInstance)\$/.test(name));
    if (key === undefined) continue;
    const fiber = get(el, key);
    const written = get(fiber, '_debugSource');
    // React 19 keeps the stack of the JSX call instead. Its lines are those of
    // the compiled file, so only the file is taken, when the stack names it.
    const stack = String(get(get(fiber, '_debugStack'), 'stack') ?? '');
    const served = stack
      .split('\n')
      .filter((line) => !line.includes('node_modules'))
      .map((line) => /(?:https?:\/\/[^/]+\/|webpack-internal:\/\/\/(?:\([^)]*\)\/)?\.\/)([^?#:\s]+\.(?:[cm]?tsx?|jsx))/.exec(line)?.[1])
      .find((file) => file !== undefined);
    return {
      components: chain(
        get(fiber, '_debugOwner'),
        // A server component is described by an object with its name.
        (owner) => get(owner, 'name') ?? nameOfType(get(owner, 'type')),
        (owner) => get(owner, '_debugOwner') ?? get(owner, 'owner'),
      ),
      source: place(get(written, 'fileName'), get(written, 'lineNumber')) ?? served ?? null,
    };
  }
  return { components: [], source: null };
}

function call(run: (spot: Spot) => unknown, spot: Spot): string {
  return `(() => { ${locate.toString()}; return (${run.toString()})(${JSON.stringify(spot)}); })()`;
}

export async function outlineAt(page: WebContents, spot: Spot): Promise<ElementOutline | null> {
  return page.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD, [{ code: call(describe, spot) }]);
}

export async function readElement(page: WebContents, spot: Spot): Promise<PickedElement | null> {
  const [outline, details, origin] = await Promise.all([
    outlineAt(page, spot),
    page.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD, [{ code: call(read, spot) }]),
    // The page's own code may have broken what this relies on; the element is
    // still worth having without it.
    page.executeJavaScript(call(readComponents, spot)).catch(() => null),
  ]);
  return outline === null || details === null ? null : { ...outline, ...details, ...parseOrigin(origin) };
}

/** `readComponents` runs in the page's own world, so the page can answer
 *  anything. */
export function parseOrigin(raw: unknown): ElementOrigin {
  if (typeof raw !== 'object' || raw === null) return { components: [], source: null };
  const isName = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= 80;
  const components: unknown = Reflect.get(raw, 'components');
  const source: unknown = Reflect.get(raw, 'source');
  return {
    components: Array.isArray(components) ? [...new Set(components.filter(isName))].slice(0, MAX_COMPONENTS) : [],
    source: typeof source === 'string' && source !== '' && source.length <= 500 ? source : null,
  };
}

export function parseSpot(raw: unknown): Spot | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const number = (key: string): number => {
    const value: unknown = Reflect.get(raw, key);
    return typeof value === 'number' && Number.isFinite(value) ? value : NaN;
  };
  const spot = { x: number('x'), y: number('y'), up: number('up') };
  return Object.values(spot).some(Number.isNaN) ? null : spot;
}

export function cropTo(
  area: unknown,
  size: { width: number; height: number },
): { x: number; y: number; width: number; height: number } | null {
  if (typeof area !== 'object' || area === null) return null;
  const edge = (from: string, along: string | null, length: number): number => {
    const at = Number(Reflect.get(area, from)) + (along === null ? 0 : Number(Reflect.get(area, along)));
    const px = along === null ? Math.floor(at * length) : Math.ceil(at * length);
    return Math.min(length, Math.max(0, px));
  };
  const x = edge('left', null, size.width);
  const y = edge('top', null, size.height);
  const width = edge('left', 'width', size.width) - x;
  const height = edge('top', 'height', size.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}
