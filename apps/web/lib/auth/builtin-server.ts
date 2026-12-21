import { cookies } from 'next/headers';

import { getCloudApiBase } from '@/lib/runtime-config';
import { BUILTIN_SESSION_COOKIE, decodeBuiltinToken, type BuiltinClaims } from './auth-provider';

/**
 * Server-side reads of the built-in provider's session cookie.
 *
 * Split from `builtin-client.ts` because `next/headers` cannot be imported into
 * a client component — the two halves share only `auth-provider.ts`.
 */

export async function getBuiltinTokenFromCookies(): Promise<string | null> {
  const store = await cookies();
  const token = store.get(BUILTIN_SESSION_COOKIE)?.value ?? null;
  return decodeBuiltinToken(token) ? token : null;
}

export async function getBuiltinClaimsFromCookies(): Promise<BuiltinClaims | null> {
  return decodeBuiltinToken(await getBuiltinTokenFromCookies());
}

/**
 * Whether the backend refuses the session in the cookie. After a password
 * change elsewhere its token still decodes as signed in.
 */
export async function isBuiltinSessionRefused(): Promise<boolean> {
  const token = await getBuiltinTokenFromCookies();
  if (!token) return false;
  const response = await fetch(`${getCloudApiBase()}/api/v1/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  return response?.status === 401;
}
