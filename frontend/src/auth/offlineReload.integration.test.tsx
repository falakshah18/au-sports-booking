import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { routes } from '@/router';
import { createQueryClient } from '@/lib/queryClient';

/*
 * F-08 (cross-browser QA, 25 Dec 2026) through the whole app with the app's own query client:
 * a signed-in student reloads while offline (the service worker serves the page, GET /me fails),
 * then the network comes back. The page used to stay on "We couldn't load this page" until Try
 * again was tapped; it now loads by itself. A real server error still waits for Try again.
 */
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 8_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('student_approved');
});

function renderApp(path: string) {
  const queryClient = createQueryClient();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { queryClient, router };
}

let meCalls = 0;
function meAnswers(answer: () => Response) {
  server.use(
    http.get(api('/me'), () => {
      meCalls += 1;
      return answer();
    }),
  );
}

const backOnline = () => act(() => void window.dispatchEvent(new Event('online')));

describe('F-08: reloaded offline, then back online', () => {
  beforeEach(() => {
    meCalls = 0;
  });

  it('loads the page by itself once the browser says it is back online', async () => {
    meAnswers(() => HttpResponse.error()); // offline: the request never reaches the server
    renderApp('/profile');
    expect(await screen.findByText("We couldn't load this page")).toBeVisible();

    server.resetHandlers(); // the network is back
    backOnline();

    expect(await screen.findByRole('heading', { name: 'Profile', level: 1 })).toBeVisible();
  });

  it('still offline when "online" fires: one more try, the same message, no loop', async () => {
    meAnswers(() => HttpResponse.error());
    renderApp('/profile');
    await screen.findByText("We couldn't load this page");
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    const before = meCalls;

    backOnline();
    await waitFor(() => expect(meCalls).toBeGreaterThan(before));
    // "Loading your account" while it tries, then the same message again.
    expect(await screen.findByText("We couldn't load this page")).toBeVisible();
    const after = meCalls;
    // One try for the event, plus the query client's own single retry of a network error.
    expect(after - before).toBeLessThanOrEqual(2);
    // And nothing more by itself: no loop.
    await act(() => new Promise((resolve) => setTimeout(resolve, 2500)));
    expect(meCalls).toBe(after);
    expect(screen.getByText("We couldn't load this page")).toBeVisible();
  });

  it('a server error (500) is not retried on "online": it waits for Try again', async () => {
    meAnswers(() => apiError(500, 'SERVER_ERROR', 'Boom'));
    renderApp('/profile');
    await screen.findByText("We couldn't load this page");
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    const before = meCalls;

    backOnline();
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(meCalls).toBe(before);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});
