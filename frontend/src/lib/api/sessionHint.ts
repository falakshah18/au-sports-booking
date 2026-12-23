import { readCookie } from './client';

/** localStorage: "1" while this browser has a signed-in session (set and cleared by SessionProvider). */
export const SIGNED_IN_KEY = 'au-sports:signed-in';

/**
 * Whether the browser holds a sign of a session, so `GET /me` is worth asking. The readable
 * `csrf_token` cookie is set beside the session cookie with the same lifetime and cleared with it;
 * the flag covers a session whose CSRF cookie was lost (`GET /me` re-issues it). Storage that
 * cannot be read counts as a hint: when unsure, ask the server rather than sign anyone out.
 */
export function hasSessionHint(): boolean {
  if (readCookie('csrf_token')) return true;
  try {
    return localStorage.getItem(SIGNED_IN_KEY) === '1';
  } catch {
    return true;
  }
}

/** Keeps the flag in step with the session (`true` once a user is known, `false` when it ends). */
export function rememberSignedIn(signedIn: boolean): void {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN_KEY, '1');
    else localStorage.removeItem(SIGNED_IN_KEY);
  } catch {
    // Storage blocked: hasSessionHint then always asks the server.
  }
}
