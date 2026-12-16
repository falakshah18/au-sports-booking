import { expect, request, test, type APIRequestContext } from '@playwright/test';
import { people } from './fixtures';
import { mailpit } from './mailpit';

/**
 * The email outbox as a Super admin sees it (GET /admin/email-outbox, #81). Every email is queued
 * in the transaction that triggers it (ADR-005), so once an action has answered, the outbox holds
 * every row it will ever send: when nothing is left to send, Mailpit holds everything the run
 * sent, and "exactly one email" can be counted without waiting for a duplicate that may come.
 */

/** A Super admin's API session, apart from any page (own cookies); dispose it when done. */
export async function superAdminApi(): Promise<APIRequestContext> {
  const baseURL = test.info().project.use.baseURL ?? 'http://localhost:8080';
  const api = await request.newContext({ baseURL });
  const { email, name } = people.superAdmin;
  const response = await api.post('/api/v1/auth/google', {
    data: { id_token: `test:${email}:${name}` },
    headers: { Origin: new URL(baseURL).origin },
  });
  if (!response.ok()) throw new Error(`Test sign-in failed: ${response.status()}`);
  return api;
}

/** Waits until the worker has sent every queued email (none PENDING, up to 30 s). */
export async function emailQueueDrained(api: APIRequestContext): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await api.get('/api/v1/admin/email-outbox/summary');
        expect(response.status(), 'GET /admin/email-outbox/summary').toBe(200);
        return ((await response.json()) as { pending: number }).pending;
      },
      { timeout: 30_000, message: 'emails still waiting to be sent' },
    )
    .toBe(0);
}

/** How many emails were ever queued since the last reset (any status). */
export async function outboxTotal(api: APIRequestContext): Promise<number> {
  const response = await api.get('/api/v1/admin/email-outbox?page_size=1');
  expect(response.status(), 'GET /admin/email-outbox').toBe(200);
  return ((await response.json()) as { total: number }).total;
}

/** Waits for the queue to send everything, then: exactly one email, and it was to `to`. */
export async function expectOnlyEmailTo(api: APIRequestContext, to: string): Promise<void> {
  await emailQueueDrained(api);
  expect(await mailpit.find(to)).toHaveLength(1);
  expect(await mailpit.total()).toBe(1);
}

/** Runs `check` with a Super admin's API session that is closed afterwards. */
export async function asSuperAdmin<T>(check: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await superAdminApi();
  try {
    return await check(api);
  } finally {
    await api.dispose();
  }
}
