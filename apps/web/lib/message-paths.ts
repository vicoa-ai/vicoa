/**
 * File and folder paths an agent mentions without linking them, in an inline
 * code span or in prose. Shape alone is only a guess (`window.location` looks
 * like a file name), so a candidate becomes clickable only once the session's
 * machine says it exists (lib/hooks/use-resolved-path).
 */

export interface PathCandidate {
  /** As written, minus any line reference. */
  path: string;
  /** 1-based line, from `:42`, `:42:7` or `#L42`. */
  line?: number;
  /** Written with a trailing separator. */
  dir: boolean;
}

/** Extensions common enough in agent output that a bare `report.html`
 *  (no folder in front of it) is worth checking for. */
const KNOWN_EXTENSIONS = new Set([
  'astro', 'bash', 'bat', 'bmp', 'c', 'cc', 'cfg', 'cjs', 'conf', 'cpp', 'cs', 'css', 'csv', 'dart',
  'db', 'diff', 'doc', 'docx', 'env', 'gif', 'go', 'gradle', 'h', 'hpp', 'htm', 'html', 'ico', 'ini',
  'ipynb', 'java', 'jpeg', 'jpg', 'js', 'json', 'jsonl', 'jsx', 'key', 'kt', 'less', 'lock', 'log',
  'lua', 'm', 'md', 'mdx', 'mjs', 'mov', 'mp3', 'mp4', 'mts', 'patch', 'pdf', 'php', 'pl', 'png',
  'ppt', 'pptx', 'proto', 'py', 'rb', 'rs', 'rst', 'sass', 'scss', 'sh', 'sql', 'sqlite', 'svelte',
  'svg', 'swift', 'tex', 'toml', 'ts', 'tsv', 'tsx', 'txt', 'vue', 'wasm', 'wav', 'webm', 'webp',
  'xls', 'xlsx', 'xml', 'yaml', 'yml', 'zip', 'zsh',
]);

const KNOWN_FILENAMES = new Set([
  'Dockerfile', 'Makefile', 'Gemfile', 'Procfile', 'LICENSE', 'Brewfile', 'Justfile', 'Rakefile',
]);

/** Characters that never appear in a path an agent would cite, but do in
 *  code (`foo()`, `a = b`, `x, y`). */
const NOT_A_PATH = /[\s()[\]{}<>"'`|*?$=,;!^]/;
/** The same, for a path the writer quoted: spaces and parentheses are then
 *  part of the name (`"My Docs/report (1).md"`). */
const NOT_A_QUOTED_PATH = /[\t\n\r<>"`|*?]/;
const URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\//i;
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i;

function extensionOf(name: string): string | null {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}

function basenameOf(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

function hasKnownName(name: string): boolean {
  const ext = extensionOf(name);
  return (ext !== null && KNOWN_EXTENSIONS.has(ext)) || KNOWN_FILENAMES.has(name);
}

/** Split off `:42`, `:42:7`, `#L42`, `#L42-L57`. */
function splitLine(raw: string): { path: string; line?: number } {
  const hash = /^(.*)#L(\d+)(?:-L?\d+)?$/i.exec(raw);
  if (hash) return { path: hash[1], line: Number(hash[2]) || undefined };
  const colon = /^(.*?[^:]):(\d+)(?::\d+)?$/.exec(raw);
  // A drive letter (`C:`) is not a line separator.
  if (colon && !/(?:^|[\\/])[a-z]$/i.test(colon[1])) {
    return { path: colon[1], line: Number(colon[2]) || undefined };
  }
  return { path: raw };
}

function candidate(raw: string, requireSeparator: boolean, quoted = false): PathCandidate | null {
  if (raw.length < 2 || raw.length > 400) return null;
  if ((quoted ? NOT_A_QUOTED_PATH : NOT_A_PATH).test(raw) || URL_LIKE.test(raw)) return null;
  // `//host`, a flag (`--out`), an npm scope (`@scope/pkg`), a Vicoa reference.
  if (raw.startsWith('//') || raw.startsWith('-') || raw.startsWith('@') || raw.startsWith('#')) {
    return null;
  }
  const { path, line } = splitLine(raw);
  if (/#/.test(path)) return null;
  const dir = /[\\/]$/.test(path);
  const trimmed = path.replace(/[\\/]+$/, '');
  // Nothing but dots and separators: `/`, `./`, `..`.
  if (!/[^./\\~]/.test(trimmed)) return null;
  const hasSeparator = /[\\/]/.test(trimmed) || dir || trimmed.startsWith('~');
  const rooted = trimmed.startsWith('/') || trimmed.startsWith('~/') || WINDOWS_DRIVE.test(trimmed);
  const recognised =
    dir || hasKnownName(basenameOf(trimmed)) || (rooted && hasSeparator);
  const result = { path, ...(line ? { line } : {}), dir };
  // Prose also needs a folder in front: a bare `report.md` mid-sentence is
  // usually a name, and `src/components` reads the same as `and/or`.
  if (requireSeparator) return hasSeparator && recognised ? result : null;
  // A code span is the agent marking a name, so `apps/web` is checked too
  // and the disk decides.
  return recognised || hasSeparator ? result : null;
}

export function inlineCodePath(text: string): PathCandidate | null {
  return candidate(text.trim(), false);
}

export function quotedPath(text: string): PathCandidate | null {
  return candidate(text, false, true);
}

/** A prose path {@link findBarePaths} matched, read back from its text. */
export function barePath(text: string): PathCandidate | null {
  return candidate(text, true);
}

/** A run that could be a path in prose: path characters only, so a sentence's
 *  own punctuation and CJK text end it. */
const BARE_RUN = /[A-Za-z0-9_.~@+\-/\\:#%]+/g;

export interface BarePathMatch extends PathCandidate {
  start: number;
  end: number;
  /** The matched text, line reference included. */
  text: string;
}

/**
 * Paths written in plain prose, held to the stricter prose rules in
 * `candidate`.
 */
export function findBarePaths(text: string): BarePathMatch[] {
  const out: BarePathMatch[] = [];
  for (const match of text.matchAll(BARE_RUN)) {
    let raw = match[0];
    const start = match.index ?? 0;
    // A sentence's punctuation after the path is not part of it.
    raw = raw.replace(/[.,:;]+$/, '');
    if (!raw) continue;
    const found = candidate(raw, true);
    if (!found) continue;
    out.push({ ...found, start, end: start + raw.length, text: raw });
  }
  return out;
}

// ---- rehype plugin ----

/** The hast property a wrapped prose path carries (`data-local-path`). */
export const LOCAL_PATH_PROPERTY = 'dataLocalPath';

/** Elements whose text is never scanned: already a link, or literal code. */
const SKIP_TAGS = new Set(['a', 'code', 'pre', 'kbd', 'script', 'style']);

// The few hast shapes this touches (the package's types aren't a dependency
// here; lib/find-highlight does the same).
interface HastText {
  type: 'text';
  value: string;
}
interface HastElement {
  type: 'element';
  tagName: string;
  properties: Record<string, unknown>;
  children: HastNode[];
}
interface HastOther {
  type: 'root' | 'comment' | 'doctype' | 'raw';
  children?: HastNode[];
}
type HastNode = HastText | HastElement | HastOther;

function splitText(node: HastText): HastNode[] | null {
  const matches = findBarePaths(node.value);
  if (matches.length === 0) return null;
  const parts: HastNode[] = [];
  let cursor = 0;
  for (const m of matches) {
    if (m.start > cursor) parts.push({ type: 'text', value: node.value.slice(cursor, m.start) });
    parts.push({
      type: 'element',
      tagName: 'span',
      properties: { [LOCAL_PATH_PROPERTY]: m.text },
      children: [{ type: 'text', value: m.text }],
    });
    cursor = m.end;
  }
  if (cursor < node.value.length) parts.push({ type: 'text', value: node.value.slice(cursor) });
  return parts;
}

function visit(parent: { children?: HastNode[] }): void {
  if (!parent.children) return;
  const next: HastNode[] = [];
  let changed = false;
  for (const child of parent.children) {
    if (child.type === 'text') {
      const parts = splitText(child);
      if (parts) {
        next.push(...parts);
        changed = true;
        continue;
      }
    } else if (child.type !== 'element' || !SKIP_TAGS.has(child.tagName)) {
      visit(child);
    }
    next.push(child);
  }
  if (changed) parent.children = next;
}

/** Rehype plugin: wrap each prose path in a `span[data-local-path]`. */
export function rehypeLocalPaths() {
  return (tree: { children?: HastNode[] }) => {
    visit(tree);
  };
}
