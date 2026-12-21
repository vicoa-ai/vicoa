'use client';

import { isBuiltinAuth } from './auth-provider';
import { getBuiltinToken } from './builtin-client';
import { signOutBrowser } from './sign-out';

const SIGNED_IN_PAGES = ['/dashboard', '/cli-auth'];

/**
 * Sign this browser out and go to sign-in after the server refused `token`
 * (null when the request had none).
 *
 * Built-in provider only: its token still looks valid here after a password
 * change elsewhere. Supabase reports its own sign-outs.
 */
export async function leaveRejectedSession(token: string | null): Promise<void> {
  if (!isBuiltinAuth() || typeof window === 'undefined') return;
  const { pathname, search } = window.location;
  if (!SIGNED_IN_PAGES.some((page) => pathname === page || pathname.startsWith(`${page}/`))) return;
  const current = getBuiltinToken();
  const signedInAgain = current !== null && current !== token;
  if (signedInAgain) return;

  await signOutBrowser();
  window.location.href = `/sign-in?redirect=${encodeURIComponent(pathname + search)}`;
}
