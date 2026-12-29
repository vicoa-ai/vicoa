import { describe, expect, it, vi } from 'vitest';

vi.mock('@/.source/index', () => ({
  docs: [
    {
      info: { path: 'agents/index.mdx' },
      title: 'Agents',
      description: 'Pick the coding agent a session runs.',
      structuredData: {
        headings: [{ id: 'switching-agents', content: 'Switching agents' }],
        contents: [
          {
            heading: 'switching-agents',
            content: 'A zephyrine handoff moves the session to another agent.',
          },
        ],
      },
    },
    {
      info: { path: 'troubleshooting.mdx' },
      title: 'Troubleshooting',
      description: 'Fix a session that will not start.',
      structuredData: {
        headings: [{ id: 'remote-sessions', content: 'Remote sessions' }],
        contents: [{ heading: 'remote-sessions', content: 'Restart the daemon on the remote machine.' }],
      },
    },
  ],
}));

import { GET } from './route';

interface SearchResult {
  id: string;
  type: 'page' | 'heading' | 'text';
  content: string;
  url: string;
}

async function search(query: string) {
  const url = new URL('/api/search', 'https://vicoa.example.com');
  url.searchParams.set('query', query);
  const response = await GET(new Request(url));
  return { status: response.status, results: (await response.json()) as SearchResult[] };
}

describe('GET /api/search', () => {
  it('finds a doc by a word only its body has, at the doc canonical URL', async () => {
    const { status, results } = await search('zephyrine');

    expect(status).toBe(200);
    const pages = new Set(results.map((result) => result.url.split('#')[0]));
    expect(pages).toEqual(new Set(['/docs/agents']));
    expect(results).toContainEqual(
      expect.objectContaining({ type: 'text', url: '/docs/agents#switching-agents' })
    );
  });

  it('answers an empty list for a word no doc has', async () => {
    const { status, results } = await search('quokkaberry');

    expect(status).toBe(200);
    expect(results).toEqual([]);
  });

  it('answers a two-letter query without an error', async () => {
    const { status, results } = await search('re');

    expect(status).toBe(200);
    expect(Array.isArray(results)).toBe(true);
  });
});
