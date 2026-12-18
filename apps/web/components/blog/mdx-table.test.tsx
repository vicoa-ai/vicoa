import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { MdxTable } from './mdx-table';

const rows = (
  <>
    <thead>
      <tr>
        <th>Tool</th>
        <th style={{ textAlign: 'right' }}>Price</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>alpha</td>
        <td style={{ textAlign: 'right' }}>$20</td>
      </tr>
    </tbody>
  </>
);

describe('MdxTable', () => {
  test('wraps the table, unchanged, in a box that scrolls sideways', () => {
    const html = renderToStaticMarkup(<MdxTable className="t">{rows}</MdxTable>);
    const box = html.match(/^<div class="([^"]*)">(.*)<\/div>$/s);
    expect(box).not.toBeNull();
    expect(box![1].split(' ')).toContain('overflow-x-auto');
    expect(box![2]).toBe(renderToStaticMarkup(<table className="t">{rows}</table>));
  });

  test.each(['blog', 'vs'])('the %s page hands markdown tables to it', (page) => {
    const source = readFileSync(
      fileURLToPath(
        new URL(`../../app/(marketing)/${page}/[slug]/page.tsx`, import.meta.url),
      ),
      'utf8',
    );
    expect(source).toMatch(/\btable: MdxTable\b/);
  });
});
