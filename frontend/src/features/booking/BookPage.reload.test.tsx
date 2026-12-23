import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, render, screen, waitFor } from '@testing-library/react';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { routes } from '@/router';
import { createTestQueryClient } from '@/test/utils';
import { findSlotCell, freeCell } from './board.testUtils';

/*
 * Review of #354, round 3 (student-r2-6): the page reloads (pull to refresh, the "Reload" toast,
 * a tab the phone discarded and restored after Share) while "You're in!" and the Invite sheet are
 * open. history.state survives, so the history the new page load finds is
 * [Profile, /book, /book "You're in!", /book Invite], and the board showed on the last one: the
 * first two Backs went /book → /book and did nothing. Seeded before any module of the app loads
 * (vi.hoisted), as a real page load finds it, then the whole app on the browser's history.
 */
vi.hoisted(() => {
  const book = { usr: null, key: 'b00k0001', idx: 1 };
  window.history.replaceState({ usr: null, key: 'pr0f1le1', idx: 0 }, '', '/profile');
  window.history.pushState(book, '', '/book');
  window.history.pushState({ ...book, __sheet: 'earlierl:1' }, '', '/book');
  window.history.pushState({ ...book, __sheet: 'earlierl:2' }, '', '/book');
});

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 8_000 });
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('student_approved');
});
afterAll(() => server.close());

describe('Book a court after a reload on "You\'re in!" with the Invite sheet open', () => {
  it('shows the board and the first Back leaves Book a court', async () => {
    const router = createBrowserRouter(routes);
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(await findSlotCell(freeCell('4:00 PM', 'Court 1'))).toBeInTheDocument();
    await waitFor(() =>
      expect((window.history.state as Record<string, unknown>).__sheet).toBeUndefined(),
    );
    expect(window.location.pathname).toBe('/book');

    await act(async () => {
      const moved = new Promise((resolve) =>
        window.addEventListener('popstate', resolve, { once: true }),
      );
      window.history.back();
      await moved;
    });
    await waitFor(() => expect(window.location.pathname).toBe('/profile'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();
  });
});
