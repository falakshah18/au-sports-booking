import { delay, http } from 'msw';
import { api, apiError, MOCK_LATENCY_MS } from '../utils';
import { authHandlers } from './auth';
import { bookingHandlers } from './booking';
import { staffAdminHandlers } from './staffAdmin';
import { staffHistoryHandlers } from './staffHistory';
import { staffOpsHandlers } from './staffOps';
import { studentHandlers } from './student';

/**
 * All mock API handlers. Order matters:
 * 1. latency (falls through to the next handler because it returns nothing),
 * 2. the area files,
 * 3. a catch-all so unimplemented endpoints fail loudly with 501 instead of hitting the network.
 */
export const handlers = [
  http.all(api('/*'), async () => {
    await delay(MOCK_LATENCY_MS);
  }),
  ...authHandlers,
  ...studentHandlers,
  ...bookingHandlers,
  ...staffHistoryHandlers,
  ...staffOpsHandlers,
  ...staffAdminHandlers,
  http.all(api('/*'), ({ request }) =>
    apiError(
      501,
      'NOT_IMPLEMENTED',
      `Mock handler not written yet: ${request.method} ${new URL(request.url).pathname}`,
    ),
  ),
];
