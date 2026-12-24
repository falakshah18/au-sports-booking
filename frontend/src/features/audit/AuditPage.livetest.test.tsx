import { act, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Activity log, live test of #354 (23 Dec 2026): queries run with networkMode 'always', so an offline or
 * failed background refresh sets isError while the data is still there. The page keeps the data.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

describe('a failed background refresh', () => {
  it('keeps the activity log on screen, with no load error over it', async () => {
    const { queryClient } = renderApp('/admin/audit', { persona: 'super_admin' });
    const shown = await screen.findByRole(
      'list',
      { name: 'Changes, newest first' },
      { timeout: 10_000 },
    );
    server.use(http.get(api('/admin/audit-logs'), () => HttpResponse.error()));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.admin.all }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("We couldn't load the activity log")).not.toBeInTheDocument();
    expect(shown).toBeInTheDocument();
  });

  it('still says so when the first load fails (nothing to keep)', async () => {
    server.use(http.get(api('/admin/audit-logs'), () => HttpResponse.error()));
    renderApp('/admin/audit', { persona: 'super_admin' });
    expect(
      await screen.findByText("We couldn't load the activity log", undefined, { timeout: 10_000 }),
    ).toBeInTheDocument();
  });
});
