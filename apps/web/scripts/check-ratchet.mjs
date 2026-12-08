#!/usr/bin/env node
/**
 * Per-file ratchet for patterns the codebase already has many of.
 *
 * Each counter walks the TypeScript AST of every non-test .ts/.tsx file under
 * the app root and counts matches per file. A file may not exceed the count
 * checked in to the baseline (a new file starts at zero), so new code can't add
 * more, and a file that has improved must lower its entry so the gain sticks.
 * Banned patterns have no baseline: one match fails.
 *
 *   node scripts/check-ratchet.mjs [<app root>] [--update]
 *
 * The baseline is `<app root>/scripts/ratchet-baseline.json`. `--update` lowers
 * entries to the current counts and never raises one; a counter with no entry
 * yet starts at today's counts.
 */

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const update = args.includes('--update');
const rootArg = args.find((a) => !a.startsWith('--'));
const ROOT = resolve(rootArg ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
const BASELINE_PATH = join(ROOT, 'scripts', 'ratchet-baseline.json');

// Resolve the compiler from the app being checked, so an app needs only its own install.
const ts = createRequire(join(ROOT, 'package.json'))('typescript');

const SKIP_DIRS = new Set(['node_modules', '.next', '.source', 'dist', 'dist-app', 'out', 'build', 'coverage', 'public']);
const isTestFile = (rel) =>
  /\.(test|spec)\.tsx?$/.test(rel) || rel.split(sep).some((part) => part === '__tests__');

const isEmptyFunctionBody = (fn) => {
  const body = fn.body;
  if (!body) return false;
  if (ts.isBlock(body)) return body.statements.length === 0;
  if (ts.isVoidExpression(body)) return true;
  if (ts.isIdentifier(body) && body.text === 'undefined') return true;
  return body.kind === ts.SyntaxKind.NullKeyword;
};

// Each counter: its key in the baseline, the fix the error names, and a predicate on AST nodes.
const COUNTERS = [
  {
    key: 'swallowed-errors',
    fix: "Don't swallow errors: handle the error (show it, log it, recover) or let it propagate.",
    match: (node) =>
      (ts.isCatchClause(node) && node.block.statements.length === 0) ||
      (ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'catch' &&
        node.arguments.length === 1 &&
        (ts.isArrowFunction(node.arguments[0]) || ts.isFunctionExpression(node.arguments[0])) &&
        isEmptyFunctionBody(node.arguments[0])),
  },
  {
    key: 'explicit-any',
    fix: "Don't type a value as `any`: give it its real type, or take `unknown` and narrow it.",
    match: (node) => node.kind === ts.SyntaxKind.AnyKeyword,
  },
  {
    key: 'type-assertions',
    fix:
      "Don't assert a type with `as`: parse or narrow the value so the compiler checks it " +
      '(a type guard, a discriminant switch, `satisfies`). `as const` is fine.',
    match: (node) =>
      (ts.isAsExpression(node) && !ts.isConstTypeReference(node.type)) || ts.isTypeAssertionExpression(node),
  },
];

const BANNED = [
  {
    key: 'compiler-suppressions',
    fix: "Don't silence the compiler with @ts-ignore, @ts-expect-error or @ts-nocheck: fix the type error.",
    pattern: /\/[/*]\s*@ts-(ignore|expect-error|nocheck)\b/,
  },
];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** @returns {Map<string, Map<string, number[]>>} counter key -> file -> line numbers */
function scan() {
  const found = new Map([...COUNTERS, ...BANNED].map((c) => [c.key, new Map()]));
  const record = (key, rel, line) => {
    const byFile = found.get(key);
    if (!byFile.has(rel)) byFile.set(rel, []);
    byFile.get(rel).push(line);
  };
  for (const file of walk(ROOT)) {
    const rel = relative(ROOT, file).split(sep).join('/');
    if (isTestFile(rel)) continue;
    const text = readFileSync(file, 'utf8');
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const lineOf = (pos) => source.getLineAndCharacterOfPosition(pos).line + 1;
    const visit = (node) => {
      for (const counter of COUNTERS) {
        if (counter.match(node)) record(counter.key, rel, lineOf(node.getStart(source)));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    text.split('\n').forEach((line, i) => {
      for (const banned of BANNED) if (banned.pattern.test(line)) record(banned.key, rel, i + 1);
    });
  }
  return found;
}

const found = scan();
const baseline = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) : {};
const baselineName = relative(process.cwd(), BASELINE_PATH) || BASELINE_PATH;

if (update) {
  const raised = [];
  for (const { key } of COUNTERS) {
    const current = Object.fromEntries([...found.get(key)].map(([rel, lines]) => [rel, lines.length]));
    const allowed = baseline[key];
    if (allowed) {
      for (const [rel, count] of Object.entries(current)) {
        const limit = allowed[rel] ?? 0;
        if (count > limit) {
          raised.push(`${rel}: ${key} ${count}, baseline ${limit}`);
          current[rel] = limit;
        }
      }
    }
    baseline[key] = Object.fromEntries(
      Object.entries(current)
        .filter(([, count]) => count > 0)
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  }
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n');
  if (raised.length > 0) {
    console.error('--update lowers a baseline, it never raises one. These files are over it; fix the code:');
    for (const r of raised) console.error(`  ${r}`);
    process.exit(1);
  }
  console.log(`Updated ${baselineName}.`);
  process.exit(0);
}

const errors = [];
const stale = [];
for (const { key, fix } of COUNTERS) {
  const allowed = baseline[key] ?? {};
  for (const [rel, lines] of found.get(key)) {
    const limit = allowed[rel] ?? 0;
    if (lines.length > limit) {
      errors.push(`${rel}: ${lines.length} ${key} (baseline ${limit}), lines ${lines.join(', ')}\n    ${fix}`);
    }
  }
  for (const [rel, limit] of Object.entries(allowed)) {
    const count = found.get(key).get(rel)?.length ?? 0;
    if (count < limit) stale.push(`${rel}: ${key} is ${count}, baseline ${limit}`);
  }
}
for (const { key, fix } of BANNED) {
  for (const [rel, lines] of found.get(key)) errors.push(`${rel}: ${key}, lines ${lines.join(', ')}\n    ${fix}`);
}

if (errors.length > 0) {
  console.error(`\n✖ New occurrences of patterns this codebase is removing:\n`);
  for (const e of errors) console.error(`  ${e}`);
  console.error(`\n  Fix the code. The per-file counts in ${baselineName} only go down.\n`);
}
if (stale.length > 0) {
  console.error(`\n✖ Fewer occurrences than the baseline allows. Lock the gain in with \`node ${relative(process.cwd(), fileURLToPath(import.meta.url))}${rootArg ? ` ${rootArg}` : ''} --update\`:\n`);
  for (const s of stale) console.error(`  ${s}`);
  console.error('');
}
if (errors.length > 0 || stale.length > 0) process.exit(1);
console.log('✓ No file over its ratchet baseline.');
