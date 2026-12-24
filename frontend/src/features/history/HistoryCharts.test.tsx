import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { setPersonaId } from '@/mocks/personas';
import { server } from '@/mocks/node';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { renderWithProviders } from '@/test/utils';
import type * as EnvModule from '@/lib/env';
import { HistoryCharts } from './HistoryCharts';

/*
 * GET /admin/analytics exists (#73, #266), so the charts are real numbers on the real API and
 * carry no "sample" or "not ready" note. Only `.env.mocks` still serves them from MSW
 * (`staffAnalytics`), where every other screen is mock data too.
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
  setPersonaId('admin');
  ensureMockCsrfCookie();
});

describe('HistoryCharts and the mock switch', () => {
  it('no longer calls the numbers samples or unbuilt, even with staffAnalytics mocked', async () => {
    mockAreas.list = ['staffAnalytics'];
    renderWithProviders(<HistoryCharts today="2026-12-11" />);
    expect(await screen.findAllByRole('figure')).toHaveLength(3);
    expect(screen.queryByText('Sample numbers, not real bookings')).not.toBeInTheDocument();
    expect(screen.queryByText(/aren't built yet|#73/)).not.toBeInTheDocument();
  });

  it('lays the cards out without stretching: "Use by court" spans both rows at xl (24 Dec 2026)', async () => {
    mockAreas.list = [];
    renderWithProviders(<HistoryCharts today="2026-12-11" />);
    const useByCourt = (await screen.findByRole('heading', { name: 'Use by court' })).closest(
      'figure',
    )!;
    // The tall card takes the right column across both rows; the grid does not stretch cards.
    expect(useByCourt).toHaveClass('xl:col-start-2', 'xl:row-span-2', 'xl:row-start-1');
    expect(useByCourt).toHaveClass('m-0', 'flex', 'min-w-0', 'flex-col');
    const grid = useByCourt.parentElement!;
    expect(grid).toHaveClass('grid', 'items-start', 'xl:grid-cols-2');
    expect(grid.className).toContain('xl:grid-rows-[auto_1fr]');
    // "Bookings per month" and "Busiest hours" carry no span: they stack in the left column.
    for (const title of ['Bookings per month', 'Busiest hours']) {
      const figure = screen.getByRole('heading', { name: title }).closest('figure')!;
      expect(figure).not.toHaveClass('xl:row-span-2');
      expect(figure.parentElement).toBe(grid);
    }
    expect(screen.getAllByRole('figure')).toHaveLength(3);
  });

  it('keeps the tall card in place when its numbers are shown', async () => {
    mockAreas.list = [];
    renderWithProviders(<HistoryCharts today="2026-12-11" />);
    const useByCourt = (await screen.findByRole('heading', { name: 'Use by court' })).closest(
      'figure',
    )!;
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show the numbers for Use by court' }));
    expect(useByCourt).toHaveClass('xl:col-start-2', 'xl:row-span-2', 'xl:row-start-1');
    expect(
      screen.getByRole('button', { name: 'Hide the numbers for Use by court' }),
    ).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows no sample note when the numbers come from the real API', async () => {
    mockAreas.list = [];
    renderWithProviders(<HistoryCharts today="2026-12-11" />);
    expect(await screen.findByRole('heading', { name: 'Bookings per month' })).toBeVisible();
    expect(screen.queryByText('Sample numbers, not real bookings')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download stats CSV' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Download stats Excel' })).toBeEnabled();
    expect(screen.getByText('Total people')).toBeInTheDocument();
  });

  it('makes the sideways-scrolling sport table keyboard reachable', async () => {
    mockAreas.list = [];
    renderWithProviders(<HistoryCharts today="2026-12-11" />);
    const region = await screen.findByRole('region', {
      name: 'People and usage by sport, scrolls sideways',
    });
    expect(region).toHaveAttribute('tabindex', '0');
  });
});
