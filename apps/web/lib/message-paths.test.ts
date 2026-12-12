import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import { describe, expect, test } from 'vitest';
import { barePath, findBarePaths, inlineCodePath, LOCAL_PATH_PROPERTY, rehypeLocalPaths } from './message-paths';

describe('inlineCodePath', () => {
  test.each([
    ['apps/web/lib/foo.ts', { path: 'apps/web/lib/foo.ts', dir: false }],
    ['apps/web/lib/foo.ts:42', { path: 'apps/web/lib/foo.ts', line: 42, dir: false }],
    ['src/a.ts:42:7', { path: 'src/a.ts', line: 42, dir: false }],
    ['src/a.ts#L10-L20', { path: 'src/a.ts', line: 10, dir: false }],
    ['screenshots/pr-12/', { path: 'screenshots/pr-12/', dir: true }],
    ['screenshots/', { path: 'screenshots/', dir: true }],
    ['report.html', { path: 'report.html', dir: false }],
    ['README.md', { path: 'README.md', dir: false }],
    ['Makefile', { path: 'Makefile', dir: false }],
    ['/Users/nick/proj/out', { path: '/Users/nick/proj/out', dir: false }],
    ['~/vicoa/screenshots/pr-335/', { path: '~/vicoa/screenshots/pr-335/', dir: true }],
    ['C:\\Users\\Nick\\proj\\report.xlsx', { path: 'C:\\Users\\Nick\\proj\\report.xlsx', dir: false }],
    // Two segments, no extension: the disk decides.
    ['apps/web', { path: 'apps/web', dir: false }],
    ['docs/设计.md', { path: 'docs/设计.md', dir: false }],
  ])('%s is a candidate', (text, expected) => {
    expect(inlineCodePath(text)).toEqual(expected);
  });

  test.each([
    'useState',
    'window.location',
    'foo()',
    'a = b',
    'npm run build',
    'https://example.com/a.ts',
    '--out=dist/report.html',
    '@scope/pkg',
    '#VIC-42',
    '/',
    './',
    '..',
    'x',
    'obj.method(arg)',
    'Array<string>',
  ])('%s is not', (text) => {
    expect(inlineCodePath(text)).toBeNull();
  });
});

describe('findBarePaths', () => {
  const texts = (text: string) => findBarePaths(text).map((m) => m.text);

  test('finds files and folders in a sentence', () => {
    expect(texts('Saved the report to docs/report.html and the shots in screenshots/pr-12/.')).toEqual([
      'docs/report.html',
      'screenshots/pr-12/',
    ]);
  });

  test('keeps a line reference, drops the sentence punctuation after it', () => {
    expect(texts('See apps/web/lib/foo.ts:42.')).toEqual(['apps/web/lib/foo.ts:42']);
    expect(findBarePaths('See apps/web/lib/foo.ts:42.')[0]).toMatchObject({
      path: 'apps/web/lib/foo.ts',
      line: 42,
    });
  });

  test('stops at CJK text and punctuation', () => {
    expect(texts('报告保存在docs/report.md，截图在 shots/home.png。')).toEqual([
      'docs/report.md',
      'shots/home.png',
    ]);
  });

  test('takes absolute and home paths', () => {
    expect(texts('Wrote /Users/nick/proj/out/data.csv and ~/notes/todo.md')).toEqual([
      '/Users/nick/proj/out/data.csv',
      '~/notes/todo.md',
    ]);
  });

  test('leaves prose that only looks a little like a path', () => {
    expect(texts('and/or, TCP/IP, 1/2, w/o, src/components, report.md, e.g. this')).toEqual([]);
  });

  test('offsets point at the match', () => {
    const text = 'open src/a.ts now';
    const [m] = findBarePaths(text);
    expect(text.slice(m.start, m.end)).toBe('src/a.ts');
  });

  test('barePath reads a match back', () => {
    expect(barePath('src/a.ts:3')).toEqual({ path: 'src/a.ts', line: 3, dir: false });
    expect(barePath('report.md')).toBeNull();
  });
});

describe('rehypeLocalPaths', () => {
  function render(markdown: string): string {
    return renderToStaticMarkup(
      createElement(Markdown, { rehypePlugins: [rehypeLocalPaths] }, markdown),
    );
  }

  test('wraps a prose path in a marked span', () => {
    expect(LOCAL_PATH_PROPERTY).toBe('dataLocalPath');
    expect(render('Saved to docs/report.html.')).toBe(
      '<p>Saved to <span data-local-path="docs/report.html">docs/report.html</span>.</p>',
    );
  });

  test('leaves code, links and code blocks alone', () => {
    const html = render(
      ['`src/a.ts` and [src/b.ts](src/b.ts)', '', '```', 'cat src/c.ts', '```'].join('\n'),
    );
    expect(html).not.toContain('data-local-path');
  });

  test('finds paths inside emphasis and list items', () => {
    const html = render('- **Wrote** out/data.csv\n- *see* docs/a.md');
    expect(html.match(/data-local-path/g)).toHaveLength(2);
  });
});
