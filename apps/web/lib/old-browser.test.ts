import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorScreenCopy } from './old-browser';

function stubBrowser({ colorMix, registeredProperties }: { colorMix: boolean; registeredProperties: boolean }) {
  vi.stubGlobal('window', registeredProperties ? { CSSPropertyRule: class {} } : {});
  vi.stubGlobal('CSS', { supports: () => colorMix });
}

afterEach(() => vi.unstubAllGlobals());

describe('errorScreenCopy', () => {
  it('suggests a reload in a supported browser', () => {
    stubBrowser({ colorMix: true, registeredProperties: true });
    expect(errorScreenCopy('This screen failed to load.')).toEqual({
      title: 'Something went wrong',
      body: 'This screen failed to load. Reloading usually fixes it.',
    });
  });

  it.each([
    ['Chrome before 111', { colorMix: false, registeredProperties: true }],
    ['Safari before 16.4 and Firefox before 128', { colorMix: true, registeredProperties: false }],
  ])('asks for a browser update in %s', (_browser, features) => {
    stubBrowser(features);
    const { title, body } = errorScreenCopy('This screen failed to load.');
    expect(title).toBe('Update your browser');
    expect(body).toMatch(/^This screen failed to load\. .*Chrome 111, Safari 16\.4 or newer\.$/);
    expect(body).not.toContain('Reloading');
  });

  it('suggests a reload when rendered on the server', () => {
    expect(errorScreenCopy('This screen failed to load.').title).toBe('Something went wrong');
  });
});
