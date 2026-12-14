import { safeNextPath } from './next';

/**
 * Where to go after sign-in from an invite link: `next` only if it is a same-origin relative
 * path to /book (the deep link), otherwise `fallback` (the normal landing page). Builds on
 * `safeNextPath` (no `//host`, scheme, backslash, control chars) and also requires the path,
 * after browser normalisation, to be exactly `/book` so `/book/../admin` or `/bookx` fail.
 */
export function safeNext(raw: string | null | undefined, fallback = '/'): string {
  const next = safeNextPath(raw);
  if (!next) return fallback;
  return new URL(next, 'https://app.invalid').pathname === '/book' ? next : fallback;
}
