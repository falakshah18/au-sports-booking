/**
 * Start or stop the E2E Docker Compose stack (#91): `pnpm e2e:up` / `pnpm e2e:down`.
 *
 * `up` moves the API's and worker's clock back to at most noon IST (TEST_CLOCK_OFFSET_SECONDS,
 * honoured only with APP_ENV=test), so a run never crosses midnight whatever the real time is.
 * The stack has its own Compose project (compose.ts), so `reset` can never empty the development
 * database. Runs with Node's type stripping: `node e2e/stack.ts up`.
 */
import { spawnSync } from 'node:child_process';
import { clockOffsetSeconds } from './clock.ts';
import { composeArgs, repoRoot } from './compose.ts';

const commands: Record<string, string[]> = {
  up: ['up', '-d', '--build', '--wait', '--wait-timeout', '300'],
  down: ['down', '-v'],
  logs: ['logs', '--no-color'],
};

const command = process.argv[2] ?? '';
const args = commands[command];
if (!args) {
  console.error(`Usage: node e2e/stack.ts ${Object.keys(commands).join('|')}`);
  process.exit(2);
}

const env = { ...process.env };
if (command === 'up') {
  env.TEST_CLOCK_OFFSET_SECONDS = String(clockOffsetSeconds(new Date()));
  console.info(`E2E stack clock offset: ${env.TEST_CLOCK_OFFSET_SECONDS} s`);
}
const result = spawnSync('docker', [...composeArgs, ...args], {
  cwd: repoRoot,
  env,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
