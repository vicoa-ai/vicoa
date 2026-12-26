#!/usr/bin/env node
/**
 * House-style checks for the app's own UI. Each failure names the fix.
 *
 * 1. Theme colours: a themeable app-chrome file may not hardcode a hex colour in
 *    a Tailwind arbitrary-value utility (`bg-[#2D2D2D]`); chrome reads semantic
 *    tokens (`bg-menu`, `text-muted-foreground`, see app/globals.css) so it flips
 *    with the light/dark/plugin theme. Inline-style hex in JS objects (label
 *    swatch data) is not matched.
 * 2. Browser dialogs: no `alert()`, `confirm()` or `prompt()`.
 * 3. Scrollbars: a scroll container (`overflow-auto`, `overflow-y-scroll`, …)
 *    styles its scrollbar.
 * 4. Shortcut labels: no literal ⌘ in UI text.
 * 5. App Store links, in code and in the docs content: https on apps.apple.com,
 *    no storefront country, and the iOS app linked only through IOS_APP_URL.
 * 6. Motion: no `animate-in` / `animate-out` classes and no `@keyframes` in a
 *    component; transitions come from styles/motion.css.
 *
 * Checks 2 to 4 and 6 read the TypeScript AST, so comments never match. Check 5 reads
 * the text, since docs pages are MDX.
 *
 * Run: `node scripts/check-house-style.mjs` (part of `pnpm lint`).
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';

const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const SCAN_DIRS = ['components', 'app', 'lib'];

// Marketing and public pages carry their own always-on styling and static copy;
// they are not app chrome.
const MARKETING_PREFIXES = [
  'components/landing/',
  'components/vs/',
  'components/blog/',
  'components/updates/',
  'app/(marketing)/',
];

const THEME_EXEMPT_PREFIXES = [
  // Intentionally fixed-dark surface: the terminal emulator, whose ANSI palette
  // is tuned against a dark background in every theme.
  'components/terminal-pane/',
  ...MARKETING_PREFIXES,
];

const THEME_EXEMPT_FILES = new Set([
  'components/desktop/window-chrome.tsx', // Windows close-button system red (#c42b1c)
  'components/onboarding/intro-slides.tsx', // decorative onboarding gradient
  // atom-one-dark's own code-block background (#282c34), applied under `dark:`
  // only — it belongs to the highlight.js theme, not to the app's token set.
  'components/files-git-panel/markdown-preview.tsx',
]);

// The one module that turns a shortcut into ⌘ or Ctrl for the platform.
const SHORTCUT_LABEL_MODULE = 'lib/desktop-shortcuts.ts';

const MOTION_EXEMPT_FILES = new Set([
  // Loops that run for as long as an agent works, not transitions.
  'components/dashboard/chat-message-item.tsx',
  'components/dashboard/session-empty-state.tsx',
]);

const IOS_APP_URL_MODULE = 'components/download/download-catalog.ts';
const CONTENT_DIR = 'content';
const CONTENT_FILE = /\.(mdx?|json|ya?ml)$/;
// Blog and comparison article bodies are gitignored in this repo (.gitignore),
// so a tree that has some copied in still passes.
const CONTENT_IGNORED = /^content\/(?:blog|vs)\/[^/]+\.mdx$/;

const HARDCODED_HEX =
  /\b(?:bg|text|border|ring|fill|stroke|from|via|to|shadow|decoration|outline|caret|accent|divide|placeholder)-\[#[0-9a-fA-F]{3,8}\b/;
const SCROLL_CONTAINER = /(?<![\w-])overflow-(?:x-|y-)?(?:auto|scroll)(?![\w-])/;
// `custom-scrollbar` (app/globals.css) is the default; the files panel's
// SCROLL_STYLE, a hidden bar, or hand-written scrollbar CSS also count.
const STYLED_SCROLLBAR = /custom-scrollbar|scrollbar-hidden|::-webkit-scrollbar|scrollbar-width|SCROLL_STYLE/;
const HANDMADE_MOTION = /(?<![\w-])animate-(?:in|out)(?![\w-])|@keyframes [\w-]+/;
const STORE_LINK = /(?:https?:\/\/)?(?:apps|itunes)\.apple\.com\/[^\s"'`)\]>]*/g;
const STOREFRONT = /^(?:https?:\/\/)?apps\.apple\.com\/[a-z]{2}\//;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const BROWSER_DIALOGS = new Set(['alert', 'confirm', 'prompt']);
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self']);

const FIX = {
  theme:
    'Use a semantic colour token from app/globals.css. If a surface is intentionally fixed (an always-dark ' +
    'editor panel), add its path to THEME_EXEMPT_PREFIXES/THEME_EXEMPT_FILES in scripts/check-house-style.mjs.',
  dialog:
    'Ask with <ConfirmDialog> (components/ui/confirm-dialog.tsx) and tell with toast from @/lib/toast. A ' +
    'browser dialog is drawn in the browser\'s own chrome, ignores the theme and blocks the page.',
  scrollbar:
    'Add `custom-scrollbar` (app/globals.css) next to the overflow class, so the scrollbar is the thin themed ' +
    'one, not the browser default.',
  shortcut:
    'Build shortcut labels with comboKeycaps/comboInline/modifierKeycaps from lib/desktop-shortcuts.ts: they ' +
    'show ⌘ on a Mac and Ctrl elsewhere. Compute them after mount, since they read navigator.',
  motion:
    'Use the shared pieces: <Collapse>, <FlipList>, <ContentSwap> and the rest are listed under Motion in ' +
    'AGENTS.md. If none fits, add a named effect to styles/motion.css, where reduced motion is handled too.',
  appStore:
    `In code, import IOS_APP_URL from ${IOS_APP_URL_MODULE}; in docs content, write that URL as it is. An ` +
    'http:// store link costs a redirect, and a country path (/sg/) sends every visitor to that country\'s store.',
};

/** @param {string} abs @param {RegExp} [pattern] @returns {string[]} */
function walk(abs, pattern = /\.(tsx?|jsx?)$/) {
  const out = [];
  for (const entry of readdirSync(abs)) {
    if (entry === 'node_modules' || entry === '.next') continue;
    const full = join(abs, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full, pattern));
    else if (pattern.test(entry)) out.push(full);
  }
  return out;
}

const IOS_APP_URL = readFileSync(join(WEB_ROOT, IOS_APP_URL_MODULE), 'utf8').match(
  /export const IOS_APP_URL = '([^']+)'/,
)?.[1];
if (!IOS_APP_URL) {
  console.error(`✖ No \`export const IOS_APP_URL = '…'\` in ${IOS_APP_URL_MODULE}; check 5 needs it.`);
  process.exit(1);
}
const IOS_APP_ID = IOS_APP_URL.match(/id\d+/)?.[0];

function appStoreViolations(rel, text, isContent) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    const at = `${rel}:${i + 1}`;
    if (!isContent && IOS_APP_ID && rel !== IOS_APP_URL_MODULE && line.includes(IOS_APP_ID)) {
      out.push(`${at}  ${IOS_APP_ID}  (import IOS_APP_URL)`);
      return;
    }
    for (const [match] of line.matchAll(STORE_LINK)) {
      const link = match.replace(TRAILING_PUNCTUATION, '');
      if (link.startsWith('http://') || link.includes('itunes.apple.com')) {
        out.push(`${at}  ${link}  (use https://apps.apple.com)`);
      } else if (STOREFRONT.test(link)) {
        out.push(`${at}  ${link}  (drop the country)`);
      } else if (isContent && IOS_APP_ID && link.includes(IOS_APP_ID) && link !== IOS_APP_URL) {
        out.push(`${at}  ${link}  (write ${IOS_APP_URL})`);
      }
    }
  });
  return out;
}

const isTestFile = (rel) => /\.(test|spec)\.[tj]sx?$/.test(rel);
const isMarketing = (rel) => MARKETING_PREFIXES.some((p) => rel.startsWith(p));
const isThemeExempt = (rel) =>
  THEME_EXEMPT_FILES.has(rel) || THEME_EXEMPT_PREFIXES.some((p) => rel.startsWith(p));

/** Names the file declares itself, so a local `confirm()` helper isn't the browser's. */
function declaredNames(source) {
  const names = new Set();
  const visit = (node) => {
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isImportSpecifier(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

const isStringish = (node) =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node);

// Climb from a class string to the whole expression that builds the class list
// (`cn(...)`, a template, a ternary, an array of parts), so a style added in
// another part of the same expression counts.
const CLASS_EXPRESSION_PARTS = new Set([
  ts.SyntaxKind.TemplateSpan,
  ts.SyntaxKind.TemplateExpression,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.BinaryExpression,
  ts.SyntaxKind.ParenthesizedExpression,
  ts.SyntaxKind.CallExpression,
  ts.SyntaxKind.ArrayLiteralExpression,
  ts.SyntaxKind.PropertyAccessExpression,
  ts.SyntaxKind.JsxExpression,
]);
function classExpression(node) {
  let top = node;
  while (top.parent && CLASS_EXPRESSION_PARTS.has(top.parent.kind)) top = top.parent;
  return top;
}

const violations = { theme: [], dialog: [], scrollbar: [], shortcut: [], motion: [], appStore: [] };

for (const dir of SCAN_DIRS) {
  let files;
  try {
    files = walk(join(WEB_ROOT, dir));
  } catch {
    continue; // dir absent
  }
  for (const file of files) {
    const rel = relative(WEB_ROOT, file).split(sep).join('/');
    if (isTestFile(rel)) continue;
    const text = readFileSync(file, 'utf8');
    violations.appStore.push(...appStoreViolations(rel, text, false));

    if ((dir === 'components' || dir === 'app') && !isThemeExempt(rel)) {
      text.split('\n').forEach((line, i) => {
        const m = line.match(HARDCODED_HEX);
        if (m) violations.theme.push(`${rel}:${i + 1}  ${m[0]}`);
      });
    }

    const kind = /\.[tj]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const lineOf = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const local = declaredNames(source);
    const checkedScroll = new Set();
    const marketing = isMarketing(rel);

    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const browserCall =
          (ts.isIdentifier(callee) && BROWSER_DIALOGS.has(callee.text) && !local.has(callee.text)) ||
          (ts.isPropertyAccessExpression(callee) &&
            ts.isIdentifier(callee.expression) &&
            GLOBAL_OBJECTS.has(callee.expression.text) &&
            BROWSER_DIALOGS.has(callee.name.text));
        if (browserCall) violations.dialog.push(`${rel}:${lineOf(node)}  ${callee.getText(source)}()`);
      }

      if (!marketing && isStringish(node) && SCROLL_CONTAINER.test(node.getText(source))) {
        const whole = classExpression(node);
        if (!checkedScroll.has(whole.pos)) {
          checkedScroll.add(whole.pos);
          if (!STYLED_SCROLLBAR.test(whole.getText(source))) {
            violations.scrollbar.push(`${rel}:${lineOf(node)}  ${node.getText(source).match(SCROLL_CONTAINER)[0]}`);
          }
        }
      }

      if (
        !marketing &&
        rel !== SHORTCUT_LABEL_MODULE &&
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) &&
        node.text.includes('⌘')
      ) {
        violations.shortcut.push(`${rel}:${lineOf(node)}  ${node.text.trim().slice(0, 60)}`);
      }

      if (
        !marketing &&
        !MOTION_EXEMPT_FILES.has(rel) &&
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node))
      ) {
        const handmade = node.text.match(HANDMADE_MOTION);
        if (handmade) violations.motion.push(`${rel}:${lineOf(node)}  ${handmade[0]}`);
      }

      ts.forEachChild(node, visit);
    };
    visit(source);
  }
}

for (const file of walk(join(WEB_ROOT, CONTENT_DIR), CONTENT_FILE)) {
  const rel = relative(WEB_ROOT, file).split(sep).join('/');
  if (CONTENT_IGNORED.test(rel)) continue;
  violations.appStore.push(...appStoreViolations(rel, readFileSync(file, 'utf8'), true));
}

const TITLES = {
  theme: 'Hardcoded theme colours in app chrome',
  dialog: 'Browser dialogs',
  scrollbar: 'Scroll containers on the default browser scrollbar',
  shortcut: 'A literal ⌘ in UI text',
  motion: 'Animation written outside styles/motion.css',
  appStore: 'App Store links',
};

let failed = false;
for (const [key, list] of Object.entries(violations)) {
  if (list.length === 0) continue;
  failed = true;
  console.error(`\n✖ ${TITLES[key]}:\n`);
  for (const v of list) console.error(`  ${v}`);
  console.error(`\n  ${FIX[key]}\n`);
}
if (failed) process.exit(1);
console.log('✓ House style: theme colours, dialogs, scrollbars, shortcut labels, motion, App Store links.');
