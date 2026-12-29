import { describe, expect, it } from 'vitest';
import { type DocSearchEntry, toDocsSearchIndexes } from './docs-search';

function entry(path: string, title: string, description?: string): DocSearchEntry {
  return {
    info: { path },
    title,
    description,
    structuredData: {
      headings: [{ id: 'first-steps', content: 'First steps' }],
      contents: [{ heading: 'first-steps', content: `Body of ${title}.` }],
    },
  };
}

describe('toDocsSearchIndexes', () => {
  it('gives each doc its canonical URL, with index pages at their folder', () => {
    const urls = toDocsSearchIndexes([
      entry('index.mdx', 'Introduction'),
      entry('agents/index.mdx', 'Agents'),
      entry('agents/claude-code.mdx', 'Claude Code'),
    ]).map((index) => index.url);

    expect(urls).toEqual(['/docs', '/docs/agents', '/docs/agents/claude-code']);
  });

  it('carries title, description and structured data over unchanged', () => {
    const source = entry('agents/claude-code.mdx', 'Claude Code', 'Run Claude Code from anywhere.');
    const [index] = toDocsSearchIndexes([source]);

    expect(index.title).toBe(source.title);
    expect(index.description).toBe(source.description);
    expect(index.structuredData).toEqual(source.structuredData);
  });
});
