import { createChunks, stringToBase64URL } from '@supabase/ssr';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSessionUserId } from './browser-token';

/** The cookies a Supabase sign-in leaves behind; long sessions span several. */
function signIn(session: unknown): string {
  const value = `base64-${stringToBase64URL(JSON.stringify(session))}`;
  return ['theme=dark', ...createChunks('sb-acme-auth-token', value).map((c) => `${c.name}=${c.value}`)].join('; ');
}

describe('readSessionUserId', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('reads the user off the session cookie, expired or not', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://acme.supabase.co');
    vi.stubGlobal('document', { cookie: signIn({ expires_at: 1, user: { id: 'u-1' } }) });
    expect(await readSessionUserId()).toBe('u-1');
  });

  it('puts a session split over several cookies back together', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://acme.supabase.co');
    const cookie = signIn({ access_token: 'x'.repeat(5000), user: { id: 'u-1' } });
    expect(cookie).toContain('sb-acme-auth-token.1=');
    vi.stubGlobal('document', { cookie });
    expect(await readSessionUserId()).toBe('u-1');
  });

  it('is null when nobody is signed in', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://acme.supabase.co');
    vi.stubGlobal('document', { cookie: 'theme=dark' });
    expect(await readSessionUserId()).toBeNull();
  });
});
