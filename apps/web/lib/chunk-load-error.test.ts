import { describe, expect, it, vi } from 'vitest';
import { isChunkLoadError, retryAfterError } from './chunk-load-error';

function webpackChunkError(message: string): Error {
  const error = new Error(message);
  error.name = 'ChunkLoadError';
  return error;
}

describe('isChunkLoadError', () => {
  it.each([
    ['missing', webpackChunkError('Loading chunk 549 failed.\n(missing: https://vicoa.ai/_next/static/chunks/549-0d1f.js)')],
    ['timeout', webpackChunkError('Loading chunk 549 failed.\n(timeout: https://vicoa.ai/_next/static/chunks/549-0d1f.js)')],
    ['error', webpackChunkError('Loading chunk 549 failed.\n(error: https://vicoa.ai/_next/static/chunks/549-0d1f.js)')],
  ])('recognises webpack ChunkLoadError (%s)', (_kind, error) => {
    expect(isChunkLoadError(error)).toBe(true);
  });

  it('recognises the message alone, without the error name', () => {
    expect(isChunkLoadError(new Error('Loading chunk 549 failed.\n(missing: https://vicoa.ai/_next/static/chunks/549-0d1f.js)'))).toBe(true);
    expect(isChunkLoadError({ message: 'Loading chunk 7 failed.\n(timeout: /a.js)' })).toBe(true);
  });

  it('recognises the name alone', () => {
    expect(isChunkLoadError(webpackChunkError('something else'))).toBe(true);
  });

  it('recognises a CSS chunk that failed to load', () => {
    const error = new Error('Loading CSS chunk 12 failed.\n(https://vicoa.ai/_next/static/css/12-a.css)');
    expect(isChunkLoadError(error)).toBe(true);
  });

  it('recognises a native import() that could not fetch its module', () => {
    expect(
      isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://vicoa.ai/_next/static/chunks/a.js')),
    ).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
  });

  it.each([
    ['an ordinary error', new Error('boom')],
    ['a React hook error', new Error('Rendered more hooks than during the previous render.')],
    ['a message that mentions a chunk later on', new Error('Failed while Loading chunk 5')],
    ['a TypeError', new TypeError("Cannot read properties of undefined (reading 'map')")],
    ['null', null],
    ['undefined', undefined],
    ['a string', 'Loading chunk 549 failed.'],
    ['an object with a non-string message', { message: 42 }],
  ])('does not treat %s as a chunk error', (_label, error) => {
    expect(isChunkLoadError(error)).toBe(false);
  });
});

describe('retryAfterError', () => {
  it('reloads the page, and does not reset, for a chunk error', () => {
    const reset = vi.fn();
    const reload = vi.fn();
    retryAfterError(webpackChunkError('Loading chunk 549 failed.\n(missing: /549.js)'), reset, reload);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reset).not.toHaveBeenCalled();
  });

  it('resets, and does not reload, for any other error', () => {
    for (const error of [new Error('boom'), null, undefined]) {
      const reset = vi.fn();
      const reload = vi.fn();
      retryAfterError(error, reset, reload);
      expect(reset).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
    }
  });

  it('reloads through window.location by default', () => {
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { reload } });
    try {
      const reset = vi.fn();
      retryAfterError(new Error('Loading CSS chunk 3 failed.\n(/3.css)'), reset);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(reset).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
