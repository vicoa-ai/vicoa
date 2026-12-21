import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const jar = { value: null as string | null };
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => (jar.value === null ? undefined : { value: jar.value }),
  }),
}));

const redirect = vi.fn();
vi.mock('next/navigation', () => ({ redirect: (target: string) => redirect(target) }));

import { redirectAuthenticatedUser } from '@/app/(login)/redirect-authenticated-user';

const session = `header.${btoa(
  JSON.stringify({ sub: 'user', exp: Math.floor(Date.now() / 1000) + 3600 }),
)}.signature`;
const backend = vi.fn<typeof fetch>();

beforeEach(() => {
  redirect.mockClear();
  backend.mockReset();
  vi.stubGlobal('fetch', backend);
  vi.stubEnv('NEXT_PUBLIC_AUTH_PROVIDER', 'builtin');
  jar.value = session;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a visitor to /sign-in with a built-in session cookie', () => {
  it('sees the form when the backend refuses the session', async () => {
    backend.mockResolvedValue(new Response('{}', { status: 401 }));

    await redirectAuthenticatedUser('/share/abc');

    expect(redirect).not.toHaveBeenCalled();
    expect(backend.mock.calls[0][1]?.headers).toEqual({ Authorization: `Bearer ${session}` });
  });

  it('is sent on when the session is good', async () => {
    backend.mockResolvedValue(new Response('{}'));

    await redirectAuthenticatedUser('/share/abc');

    expect(redirect).toHaveBeenCalledWith('/share/abc');
  });

  it.each([
    ['answers 500', () => Promise.resolve(new Response('{}', { status: 500 }))],
    ['is unreachable', () => Promise.reject(new TypeError('fetch failed'))],
  ])('is sent on when the backend %s', async (_what, answer) => {
    backend.mockImplementation(answer);

    await redirectAuthenticatedUser('/share/abc');

    expect(redirect).toHaveBeenCalledWith('/share/abc');
  });

  it('sees the form, without a request, when there is no cookie', async () => {
    jar.value = null;

    await redirectAuthenticatedUser();

    expect(redirect).not.toHaveBeenCalled();
    expect(backend).not.toHaveBeenCalled();
  });
});
