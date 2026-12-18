import { execFileSync } from 'node:child_process';
import { composeArgs, repoRoot } from '../compose';

/** The fixture people (backend/app/e2e_fixtures.py); made-up names. */
export const people = {
  ananya: { email: 'ananya.shah@ahduni.edu.in', name: 'Ananya Shah' },
  rohan: { email: 'rohan.mehta@ahduni.edu.in', name: 'Rohan Mehta' },
  kavya: { email: 'kavya.nair@ahduni.edu.in', name: 'Kavya Nair' },
  newStudent: { email: 'neel.desai@ahduni.edu.in', name: 'Neel Desai' },
  pendingStudent: { email: 'meera.joshi@ahduni.edu.in', name: 'Meera Joshi' },
  // Two more waiting students for the ID check email spec (#88).
  pendingDev: { email: 'dev.patel@ahduni.edu.in', name: 'Dev Patel' },
  pendingIsha: { email: 'isha.kapoor@ahduni.edu.in', name: 'Isha Kapoor' },
  rejectedStudent: { email: 'farhan.ali@ahduni.edu.in', name: 'Farhan Ali' },
  expiredStudent: { email: 'tara.menon@ahduni.edu.in', name: 'Tara Menon' },
  superAdmin: { email: 'sunita.rao@ahduni.edu.in', name: 'Sunita Rao' },
  // The two Admins (no Sports & courts, Booking rules or Rules & regulations pages; the rest a Super admin can do).
  admin: { email: 'imran.qureshi@ahduni.edu.in', name: 'Imran Qureshi' },
  secondAdmin: { email: 'leela.iyer@ahduni.edu.in', name: 'Leela Iyer' },
};

export const venues = {
  badminton: 'Badminton Court 1',
  tableTennis: 'Table tennis Table 1',
  tennis: 'Tennis Court',
};

function fixtures(...args: string[]): string {
  return execFileSync(
    'docker',
    [...composeArgs, 'exec', '-T', 'api', 'python', '-m', 'app.e2e_fixtures', ...args],
    { cwd: repoRoot, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf-8' },
  );
}

/** The API's "now" (ISO 8601), moved back by the stack's TEST_CLOCK_OFFSET_SECONDS. */
export function serverClock(): string {
  return fixtures('clock').trim();
}

/** Empty the data and seed the fixtures (refused by the backend unless APP_ENV=test). */
export function resetData(): void {
  fixtures('reset');
}

/** A CONFIRMED booking made through the booking service; `tomorrow-HH:MM` is any slot start tomorrow. */
export function seedBooking(
  student: string,
  venue: string,
  slot: 'current' | 'next' | `tomorrow-${string}`,
): void {
  fixtures('seed-booking', '--student', student, '--venue', venue, '--slot', slot);
}

/** One FAILED "You can now book" email to a fixture student (the Activity log's banner, #90). */
export function seedFailedEmail(to: string): void {
  fixtures('seed-failed-email', '--to', to);
}
