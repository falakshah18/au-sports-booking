import { test, type Page } from '@playwright/test';

/**
 * Sign in without Google (backend AUTH_TEST_MODE): `page.request` shares the page's cookie jar,
 * so the session cookie is in place before the page opens. The API checks the Origin header.
 */
export async function signInAs(
  page: Page,
  person: { email: string; name: string },
  path = '/',
): Promise<void> {
  const origin = new URL(test.info().project.use.baseURL ?? 'http://localhost:8080').origin;
  const response = await page.request.post('/api/v1/auth/google', {
    data: { id_token: `test:${person.email}:${person.name}` },
    headers: { Origin: origin },
  });
  if (!response.ok()) throw new Error(`Test sign-in failed: ${response.status()}`);
  await page.goto(path);
}
