import { execFileSync } from 'node:child_process';
import path from 'node:path';

const repoRoot = path.resolve(process.cwd(), '..');
const composeFiles = ['-f', 'docker-compose.yml', '-f', 'docker-compose.e2e.yml'];

/** The fixture people (backend/app/e2e_fixtures.py); made-up names. */
export const people = {
  ananya: { email: 'ananya.shah@ahduni.edu.in', name: 'Ananya Shah' },
  rohan: { email: 'rohan.mehta@ahduni.edu.in', name: 'Rohan Mehta' },
  kavya: { email: 'kavya.nair@ahduni.edu.in', name: 'Kavya Nair' },
  newStudent: { email: 'neel.desai@ahduni.edu.in', name: 'Neel Desai' },
  superAdmin: { email: 'sunita.rao@ahduni.edu.in', name: 'Sunita Rao' },
  reception: { email: 'imran.qureshi@ahduni.edu.in', name: 'Imran Qureshi' },
  viewOnly: { email: 'leela.iyer@ahduni.edu.in', name: 'Leela Iyer' },
};

export const venues = {
  badminton: 'Badminton Court 1',
  tableTennis: 'Table tennis Table 1',
  tennis: 'Tennis Court',
};

function fixtures(...args: string[]): void {
  execFileSync(
    'docker',
    ['compose', ...composeFiles, 'exec', '-T', 'api', 'python', '-m', 'app.e2e_fixtures', ...args],
    { cwd: repoRoot, stdio: 'inherit' },
  );
}

/** Empty the data and seed the fixtures (refused by the backend unless APP_ENV=test). */
export function resetData(): void {
  fixtures('reset');
}

/** A CONFIRMED booking made through the booking service. */
export function seedBooking(
  student: string,
  venue: string,
  slot: 'current' | 'next' | 'tomorrow-10:00',
): void {
  fixtures('seed-booking', '--student', student, '--venue', venue, '--slot', slot);
}
