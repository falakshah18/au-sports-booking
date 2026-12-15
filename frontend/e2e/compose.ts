import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository root (docker-compose.yml lives there). */
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * `docker compose` arguments for the E2E stack. The project name is always passed with `-p`, which
 * beats COMPOSE_PROJECT_NAME in .env or the shell: the E2E database (emptied by `reset`) is never
 * the development stack's.
 */
export const composeArgs = [
  'compose',
  '-p',
  process.env.E2E_PROJECT_NAME || 'au-sports-e2e',
  '-f',
  'docker-compose.yml',
  '-f',
  'docker-compose.e2e.yml',
];
