import { setupServer } from 'msw/node';
import { handlers } from './handlers';

/**
 * MSW server for Vitest integration tests:
 *   beforeAll(() => server.listen()); afterEach(() => server.resetHandlers()); afterAll(() => server.close());
 * Call ensureMockCsrfCookie() (from ./utils) before mutations and resetDb() (from ./db) between tests.
 */
export const server = setupServer(...handlers);
