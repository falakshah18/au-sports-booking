import { screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { setPersonaId } from '@/mocks/personas';
import { server } from '@/mocks/node';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { renderWithProviders } from '@/test/utils';
import type * as EnvModule from '@/lib/env';
import { HistoryCharts } from './HistoryCharts';

/*
 * GET /admin/analytics is not built yet (#73), so the default dev config (.env.development) keeps
 * the `staffAnalytics` mock area on. The charts must then say the numbers are samples, never pass
 * them off as real bookings next to the real history table.
 */
const mockAreas = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock('@/lib/env', async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  return {
    ...actual,
    env: {
      ...actual.env,
      get mockAreas() {
        return mockAreas.list;
      },
    },
  };
});

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  setPersonaId('view_only');
  ensureMockCsrfCookie();
});

describe('HistoryCharts and the mock switch', () => {
  it('labels the charts as sample numbers when the staffAnalytics area is mocked', async () => {
    mockAreas.list = ['staffAnalytics'];
    renderWithProviders(<HistoryCharts today="2026-12-11" />);
    expect(await screen.findByText('Sample numbers, not real bookings')).toBeVisible();
    expect(screen.getAllByRole('figure')).toHaveLength(3);
  });

  it('shows no sample note when the numbers come from the real API', async () => {
    mockAreas.list = [];
    renderWithProviders(<HistoryCharts today="2026-12-11" />);
    expect(await screen.findByRole('heading', { name: 'Bookings per month' })).toBeVisible();
    expect(screen.queryByText('Sample numbers, not real bookings')).not.toBeInTheDocument();
  });
});
