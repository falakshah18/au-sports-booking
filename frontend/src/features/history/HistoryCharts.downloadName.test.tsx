import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { renderWithProviders } from '@/test/utils';
import { HistoryCharts } from './HistoryCharts';

/*
 * F-04 (cross-browser QA, 25 Dec 2026): "Download stats CSV / Excel" saved
 * `au-sports-usage-stats_<from>_<to>`, while the other exports say whose they are in full. The
 * University is never "AU" alone (ADR-020): `ahmedabad-university-sports-usage-stats_<from>_<to>`.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  setPersonaId('admin');
  ensureMockCsrfCookie();
});

function stubDownload() {
  const saved: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
  URL.createObjectURL = vi.fn(() => 'blob:stats');
  URL.revokeObjectURL = vi.fn();
  return saved;
}

const DATES = String.raw`\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}`;

describe('F-04 usage-stats downloads name the University in full', () => {
  it.each([
    ['Download stats CSV', 'csv'],
    ['Download stats Excel', 'xlsx'],
  ])('%s saves ahmedabad-university-sports-usage-stats_<from>_<to>.%s', async (name, ext) => {
    const saved = stubDownload();
    const user = userEvent.setup();
    renderWithProviders(<HistoryCharts today="2026-12-11" />);
    await user.click(await screen.findByRole('button', { name }));
    expect(await screen.findByText('Usage stats downloaded.')).toBeVisible();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatch(
      new RegExp(String.raw`^ahmedabad-university-sports-usage-stats_${DATES}\.${ext}$`),
    );
    expect(saved[0]).not.toMatch(/^au[-_]/i);
  });

  it('a download with no filename from the server still names the University in full', async () => {
    const saved = stubDownload();
    server.use(
      http.get(api('/admin/analytics'), ({ request }) =>
        new URL(request.url).searchParams.get('format')
          ? new HttpResponse('x', { headers: { 'Content-Type': 'text/csv' } })
          : undefined,
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<HistoryCharts today="2026-12-11" />);
    await user.click(await screen.findByRole('button', { name: 'Download stats CSV' }));
    expect(await screen.findByText('Usage stats downloaded.')).toBeVisible();
    expect(saved).toEqual(['ahmedabad-university-sports-usage-stats.csv']);
  });
});
