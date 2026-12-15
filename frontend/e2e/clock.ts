/**
 * The E2E clock (#91). The stack's API and worker run with their clock moved back to at most noon
 * IST (backend TEST_CLOCK_OFFSET_SECONDS, set by `pnpm e2e:up`), and every browser copies the
 * server's clock, so no run crosses midnight or depends on the time of day. Pure functions only:
 * unit-tested in clock.test.ts (part of the normal vitest run, no stack needed).
 */

const IST_OFFSET_MS = 5.5 * 3_600_000; // Asia/Kolkata has no daylight saving
const DAY_MS = 24 * 3_600_000;

/** The backend refuses offsets beyond a day (app.core.time.MAX_TEST_CLOCK_OFFSET_SECONDS). */
export const MAX_OFFSET_SECONDS = 86_400;

/** Server time-of-day after which a run could reach midnight: restart the stack instead. */
export const LATEST_SAFE_IST_MINUTES = 22 * 60;

/** Minutes since IST midnight. */
export function istMinutesOfDay(at: Date): number {
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

/**
 * TEST_CLOCK_OFFSET_SECONDS for a stack started at `now`: zero before noon IST, otherwise back to
 * noon IST today. Never positive (the session token's `iat` is checked against the real clock).
 */
export function clockOffsetSeconds(now: Date): number {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const noonIst =
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 12) - IST_OFFSET_MS;
  return Math.min(0, Math.floor((noonIst - now.getTime()) / 1000));
}

/** The IST calendar day `daysAhead` after `at`, as YYYY-MM-DD. */
export function istDay(at: Date, daysAhead = 0): string {
  return new Date(at.getTime() + IST_OFFSET_MS + daysAhead * DAY_MS).toISOString().slice(0, 10);
}

/** Why a run must not start at server time `serverNow`, or `null` when it is safe. */
export function unsafeStartReason(serverNow: Date): string | null {
  if (Number.isNaN(serverNow.getTime())) return 'The stack did not report a valid time.';
  if (istMinutesOfDay(serverNow) < LATEST_SAFE_IST_MINUTES) return null;
  return (
    'The E2E stack clock is past 22:00 IST, so this run could cross midnight. ' +
    'Restart the stack with `pnpm e2e:up` (it moves the clock back to noon IST).'
  );
}

/** Milliseconds from `at` to the next IST hour, where the fixtures' hour-long slots start. */
export function msToNextIstHour(at: Date): number {
  const hourMs = 3_600_000;
  return hourMs - ((at.getTime() + IST_OFFSET_MS) % hourMs);
}
