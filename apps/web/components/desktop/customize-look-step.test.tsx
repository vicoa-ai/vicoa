import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ThemeProvider } from '@/components/theme-provider';
import { CustomizeLookStep } from './customize-look-step';

describe('CustomizeLookStep', () => {
  it('offers the three schemes with the current one picked', () => {
    const html = renderToStaticMarkup(
      <ThemeProvider defaultTheme="dark">
        <CustomizeLookStep onContinue={() => {}} />
      </ThemeProvider>,
    );
    const radios = html.match(/<button[^>]*role="radio"[^>]*>/g) ?? [];
    expect(radios.map((r) => [r.match(/value="(\w+)"/)?.[1], r.includes('aria-checked="true"')])).toEqual([
      ['system', false],
      ['light', false],
      ['dark', true],
    ]);
  });
});
