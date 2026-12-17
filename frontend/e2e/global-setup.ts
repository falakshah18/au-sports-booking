import type { FullConfig } from '@playwright/test';
import { unsafeStartReason } from './clock';
import { resetData, serverClock } from './helpers/fixtures';

/**
 * One worker (the specs share one database), browsers on the server's clock, fresh data.
 * No waiting: `pnpm e2e:up` moved the stack's clock back to at most noon IST, so a run that
 * starts here cannot reach midnight; a stack left running too long is refused, not waited for.
 */
export default function globalSetup(config: FullConfig): void {
  if (config.workers !== 1) {
    throw new Error(`The E2E specs share one database: run with 1 worker, not ${config.workers}.`);
  }
  const serverNow = new Date(serverClock());
  const unsafe = unsafeStartReason(serverNow);
  if (unsafe) throw new Error(unsafe);
  // Passed to the test workers (helpers/test.ts installs it in every browser context).
  process.env.E2E_CLOCK_OFFSET_MS = String(serverNow.getTime() - Date.now());
  resetData();
}
