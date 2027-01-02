import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { TranscriptHeader } from './transcript-header';

describe('TranscriptHeader', () => {
  test('a spinner while loading, the plain spacer otherwise, at the same height', () => {
    const spinner = renderToStaticMarkup(<TranscriptHeader mode="spinner" />);
    const spacer = renderToStaticMarkup(<TranscriptHeader mode="spacer" />);
    expect(spinner).toContain('animate-spin');
    expect(spacer).toBe('<div class="h-6"></div>');
    expect(spinner).toMatch(/class="[^"]*\bh-6\b/);
  });
});
