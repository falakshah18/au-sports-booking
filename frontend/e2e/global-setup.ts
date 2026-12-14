import { resetData } from './helpers/fixtures';

/** "Today" must not change mid-run: between 23:55 and 23:59 IST, wait until 00:00:30 IST. */
export function msUntilSafeIst(now: Date): number {
  const ist = new Date(now.getTime() + 5.5 * 3_600_000); // IST has no daylight saving
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  if (minutes < 23 * 60 + 55) return 0;
  const midnight = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1);
  return midnight + 30_000 - ist.getTime();
}

export default async function globalSetup() {
  const wait = msUntilSafeIst(new Date());
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  resetData();
}
