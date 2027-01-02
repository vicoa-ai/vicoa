import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { ChatFindBar } from './chat-find-bar';

const noop = () => {};

function bar(props: Partial<Parameters<typeof ChatFindBar>[0]>): string {
  return renderToStaticMarkup(
    <ChatFindBar
      query="zebra-marker"
      focusToken={0}
      onQueryChange={noop}
      matchCount={0}
      activeOrdinal={0}
      onNext={noop}
      onPrev={noop}
      onClose={noop}
      {...props}
    />,
  );
}

describe('ChatFindBar', () => {
  test('a miss in the loaded messages offers to search earlier, not "No results"', () => {
    const html = bar({ scope: 'loaded-only' });
    expect(html).toContain('No match in the loaded messages.');
    expect(html).toContain('Search earlier');
    expect(html).not.toContain('No results');
    expect(html).not.toContain('0/0');
  });

  test('while searching earlier it says so', () => {
    const html = bar({ scope: 'searching' });
    expect(html).toContain('Searching earlier messages');
    expect(html).not.toContain('No results');
    expect(html).not.toContain('Search earlier<');
  });

  test('with nothing left to load, a miss is "No results" as before', () => {
    const html = bar({});
    expect(html).toContain('No results');
    expect(html).not.toContain('Search earlier');
  });

  test('matches show the count', () => {
    expect(bar({ matchCount: 3, activeOrdinal: 2 })).toContain('2/3');
  });
});
