import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const clearCache = vi.fn(async () => {});
vi.mock('@/lib/client-cache', () => ({ clientCache: { clear: () => clearCache() } }));

import { getBackendAPI } from '@/lib/backend-api';
import { leaveRejectedSession } from './rejected-session';

function token(id: string, expiresIn = 3600): string {
  const payload = { sub: id, exp: Math.floor(Date.now() / 1000) + expiresIn };
  return `header.${btoa(JSON.stringify(payload))}.signature`;
}

const OLD = token('old');
const NEW = token('new');

function browser(path: string, session: string | null) {
  const url = new URL(path, 'http://localhost:3000');
  const location = { protocol: 'http:', pathname: url.pathname, search: url.search, href: url.href };
  const jar = { value: session };
  vi.stubGlobal('window', { location });
  vi.stubGlobal('document', {
    get cookie() {
      return jar.value === null ? 'theme=dark' : `theme=dark; vicoa_session=${jar.value}`;
    },
    set cookie(line: string) {
      jar.value = line.includes('Max-Age=0') ? null : line.split('=')[1].split(';')[0];
    },
  });
  return { location, jar, start: url.href };
}

beforeEach(() => {
  clearCache.mockClear();
  vi.stubEnv('NEXT_PUBLIC_AUTH_PROVIDER', 'builtin');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('leaveRejectedSession', () => {
  it('signs out and goes to sign-in with the way back', async () => {
    const { location, jar } = browser('/dashboard/tasks?view=board', OLD);
    await leaveRejectedSession(OLD);
    expect(jar.value).toBeNull();
    expect(clearCache).toHaveBeenCalledOnce();
    expect(location.href).toBe('/sign-in?redirect=%2Fdashboard%2Ftasks%3Fview%3Dboard');
  });

  it('leaves a newer sign-in alone', async () => {
    const { location, jar, start } = browser('/dashboard', NEW);
    await leaveRejectedSession(OLD);
    expect(jar.value).toBe(NEW);
    expect(location.href).toBe(start);
    expect(clearCache).not.toHaveBeenCalled();
  });

  it('follows when another tab already signed this browser out', async () => {
    const { location } = browser('/dashboard', null);
    await leaveRejectedSession(OLD);
    expect(location.href).toBe('/sign-in?redirect=%2Fdashboard');
  });

  it('goes to sign-in once the session has expired', async () => {
    const { location } = browser('/dashboard', token('old', -1));
    await leaveRejectedSession(null);
    expect(location.href).toBe('/sign-in?redirect=%2Fdashboard');
  });

  it('keeps the CLI sign-in request it interrupted', async () => {
    const { location } = browser('/cli-auth?port=4242&state=abc', OLD);
    await leaveRejectedSession(OLD);
    expect(location.href).toBe('/sign-in?redirect=%2Fcli-auth%3Fport%3D4242%26state%3Dabc');
  });

  it('stays on a public page', async () => {
    const { location, jar, start } = browser('/share/abc', OLD);
    await leaveRejectedSession(OLD);
    expect([location.href, jar.value]).toEqual([start, OLD]);
  });

  it('does nothing on a Supabase build', async () => {
    vi.stubEnv('NEXT_PUBLIC_AUTH_PROVIDER', 'supabase');
    const { location, jar, start } = browser('/dashboard', OLD);
    await leaveRejectedSession(OLD);
    expect([location.href, jar.value]).toEqual([start, OLD]);
  });
});

describe('a refused API request', () => {
  const answer = (status: number) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"detail":"no"}', { status })));

  it('ends the session on a 401', async () => {
    const { location } = browser('/dashboard', OLD);
    answer(401);
    await expect(getBackendAPI(true).listMachines()).rejects.toMatchObject({ status: 401 });
    await vi.waitFor(() => expect(location.href).toBe('/sign-in?redirect=%2Fdashboard'));
  });

  it.each([403, 500, 503])('keeps it on a %i', async (status) => {
    const { location, jar, start } = browser('/dashboard', OLD);
    answer(status);
    await expect(getBackendAPI(true).listMachines()).rejects.toMatchObject({ status });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([location.href, jar.value]).toEqual([start, OLD]);
  });
});
