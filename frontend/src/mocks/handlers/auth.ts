/** Auth & session: /health, /auth/google, /auth/logout, /me. Owner: foundation (auth page may extend). */
import { http, HttpResponse } from 'msw';
import { getLastSignedInPersonaId, setPersonaId } from '../personas';
import { runExpirySweep, toMe } from '../rules';
import { api, apiError, currentUser, ensureMockCsrfCookie } from '../utils';

export const authHandlers = [
  http.get(api('/health'), () => HttpResponse.json({ status: 'ok', checks: { database: 'ok' } })),

  /** Mock Google sign-in: any id_token signs in as the last persona used (default: approved student). */
  http.post(api('/auth/google'), () => {
    setPersonaId(getLastSignedInPersonaId());
    ensureMockCsrfCookie();
    const user = currentUser();
    if (!user) return apiError(401, 'UNAUTHENTICATED', 'Sign-in failed.');
    return HttpResponse.json(toMe(user));
  }),

  http.post(api('/auth/logout'), () => {
    setPersonaId('signed_out');
    return new HttpResponse(null, { status: 204 });
  }),

  http.get(api('/me'), () => {
    // Stand-in for the worker's daily expiry sweep (idempotent; the mock day never rolls over).
    runExpirySweep();
    const user = currentUser();
    if (!user) return apiError(401, 'UNAUTHENTICATED', 'Please sign in.');
    return HttpResponse.json(toMe(user));
  }),
];
