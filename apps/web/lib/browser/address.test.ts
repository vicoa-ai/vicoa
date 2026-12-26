import { describe, expect, test } from 'vitest';
import {
  displayAddress,
  hostLabel,
  inlineLoopbackUrl,
  isLoopbackUrl,
  nextZoom,
  parseAddress,
  sameOrigin,
} from './address';

describe('parseAddress', () => {
  test.each([
    ['localhost:3000', 'http://localhost:3000/'],
    ['localhost', 'http://localhost/'],
    ['LOCALHOST:3000/Docs', 'http://localhost:3000/Docs'],
    [':3000', 'http://localhost:3000/'],
    ['3000', 'http://localhost:3000/'],
    ['3000/admin?x=1', 'http://localhost:3000/admin?x=1'],
    ['app.localhost:3000', 'http://app.localhost:3000/'],
    ['127.0.0.1:8080/a', 'http://127.0.0.1:8080/a'],
    ['0.0.0.0:8000', 'http://localhost:8000/'],
    ['http://0.0.0.0:8000/x', 'http://localhost:8000/x'],
    ['[::1]:5173', 'http://[::1]:5173/'],
    ['192.168.1.20:3000', 'http://192.168.1.20:3000/'],
    ['192.168.1.20', 'http://192.168.1.20/'],
    ['studio.local', 'http://studio.local/'],
    ['devbox:3000', 'http://devbox:3000/'],
  ])('opens %s over http', (typed, url) => {
    expect(parseAddress(typed)).toBe(url);
  });

  test.each([
    ['github.com', 'https://github.com/'],
    ['  github.com/a/b#c ', 'https://github.com/a/b#c'],
    ['http://example.com', 'http://example.com/'],
    ['https://localhost:3000', 'https://localhost:3000/'],
  ])('opens the site %s', (typed, url) => {
    expect(parseAddress(typed)).toBe(url);
  });

  test.each(['next js docs', 'react', 'what is localhost:3000', 'node.js vs deno', '99999', '7', 'file:///etc/hosts', 'javascript:alert(1)'])(
    'searches the web for %s',
    (typed) => {
      expect(parseAddress(typed)).toBe(`https://www.google.com/search?q=${encodeURIComponent(typed)}`);
    },
  );

  test('has nothing to open for a blank', () => {
    expect(parseAddress('   ')).toBeNull();
  });
});

test('isLoopbackUrl tells this computer from any other host', () => {
  for (const url of ['http://localhost:3000/a', 'https://localhost', 'http://127.0.0.1', 'http://[::1]:3000', 'http://a.localhost:1']) {
    expect(isLoopbackUrl(url), url).toBe(true);
  }
  for (const url of ['http://localhost.evil.com', 'https://github.com', 'http://192.168.1.2', 'localhost:3000', 'file://localhost/x', '']) {
    expect(isLoopbackUrl(url), url).toBe(false);
  }
});

test('displayAddress drops the scheme and a lone slash', () => {
  expect(displayAddress('http://localhost:3000/')).toBe('localhost:3000');
  expect(displayAddress('https://github.com/a/')).toBe('github.com/a/');
  expect(displayAddress('http://localhost:3000/?q=1')).toBe('localhost:3000/?q=1');
});

test('hostLabel and sameOrigin', () => {
  expect(hostLabel('http://localhost:3000/a')).toBe('localhost:3000');
  expect(sameOrigin('http://localhost:3000/a', 'http://localhost:3000/b?c')).toBe(true);
  expect(sameOrigin('http://localhost:3000', 'http://localhost:3001')).toBe(false);
  expect(sameOrigin('http://localhost:3000', 'https://localhost:3000')).toBe(false);
  expect(sameOrigin('nonsense', 'nonsense')).toBe(false);
});

test('inlineLoopbackUrl takes only a page on this computer', () => {
  expect(inlineLoopbackUrl('localhost:3000')).toBe('http://localhost:3000/');
  expect(inlineLoopbackUrl('http://127.0.0.1:8080/admin')).toBe('http://127.0.0.1:8080/admin');
  expect(inlineLoopbackUrl('http://localhost/')).toBe('http://localhost/');
  for (const text of ['localhost', '3000', ':3000', 'github.com', 'https://github.com', 'curl localhost:3000', 'server.ts:42']) {
    expect(inlineLoopbackUrl(text), text).toBeNull();
  }
});

test('nextZoom walks the steps and stops at the ends', () => {
  expect(nextZoom(1, 'in')).toBe(1.1);
  expect(nextZoom(1, 'out')).toBe(0.9);
  expect(nextZoom(1.2, 'in')).toBe(1.25);
  expect(nextZoom(1.0954451150103321, 'in')).toBe(1.25);
  expect(nextZoom(5, 'in')).toBe(5);
  expect(nextZoom(0.25, 'out')).toBe(0.25);
});
