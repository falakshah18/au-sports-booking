import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/* History & export (AD09) through the real router and the MSW backend, at 2:20 PM IST on Fri 11 Dec. */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const historyRequests = () => {
  const urls: URL[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/admin/bookings/history')) urls.push(url);
  });
  return urls;
};

/** The bookings table (the charts below it have tables of their own). */
const HISTORY_TABLE = { name: /^Bookings (today|this week|this month|in )/ };

async function open(persona: 'admin' | 'super_admin' = 'admin') {
  const app = renderApp('/admin/history', { persona });
  const table = await screen.findByRole('table', HISTORY_TABLE);
  return { ...app, table };
}

const bodyRows = (table: HTMLElement) => within(table).getAllByRole('row').slice(1);

describe('History & export', () => {
  afterEach(() => server.events.removeAllListeners());

  it('lists this week by default with counts only from the server, for an Admin', async () => {
    const urls = historyRequests();
    const { table } = await open('admin');
    expect(
      within(table).getByText('Bookings this week', { selector: 'caption' }),
    ).toBeInTheDocument();
    expect(bodyRows(table).length).toBeGreaterThan(0);
    const first = urls[0];
    expect(first.searchParams.get('from_date')).toBe('2026-12-07');
    expect(first.searchParams.get('to_date')).toBe('2026-12-11');
    expect(screen.getByText(/^Showing \d+ of \d+ this week$/)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Bookings per month' })).toBeVisible();
  });

  it('lets a long court name wrap instead of widening the table', async () => {
    const { table } = await open();
    const court = within(table).getAllByText(/ · /)[0];
    expect(court.closest('td')).toHaveClass('wrap-anywhere');
    // The Student name/email wraps too (`wrap-anywhere` is overflow-wrap: anywhere).
    const student = within(table)
      .getAllByRole('button')
      .find((button) => button.classList.contains('wrap-anywhere'));
    expect(student).toBeTruthy();
  });

  it('filters with a Status dropdown: All statuses, Booked, Played or Cancelled (22 Dec 2026)', async () => {
    const urls = historyRequests();
    const { user } = await open();
    const status = screen.getByRole('combobox', { name: 'Status' });
    expect(
      within(status)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All statuses', 'Booked', 'Played', 'Cancelled']);
    expect(status).toHaveDisplayValue('All statuses');
    expect(screen.queryByRole('group', { name: 'What happened' })).not.toBeInTheDocument();
    await user.selectOptions(status, 'Cancelled');
    await waitFor(() => expect(urls.at(-1)!.searchParams.getAll('outcome')).toEqual(['cancelled']));
    expect(urls.at(-1)!.searchParams.has('status')).toBe(false);
    await waitFor(() =>
      bodyRows(screen.getByRole('table', HISTORY_TABLE)).forEach((row) =>
        expect(row).toHaveTextContent(/Cancelled by (student|office)/),
      ),
    );
    await user.selectOptions(status, 'All statuses');
    await waitFor(() =>
      expect(
        bodyRows(screen.getByRole('table', HISTORY_TABLE)).some((row) =>
          /Played|Booked/.test(row.textContent ?? ''),
        ),
      ).toBe(true),
    );
  });

  it('"Booked" lists only bookings still to be played (outcome=upcoming)', async () => {
    const urls = historyRequests();
    const { user } = await open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'Booked');
    await waitFor(() => expect(urls.at(-1)!.searchParams.getAll('outcome')).toEqual(['upcoming']));
    await waitFor(() => {
      const rows = bodyRows(screen.getByRole('table', HISTORY_TABLE));
      expect(rows.length).toBeGreaterThan(0);
      rows.forEach((row) => {
        expect(within(row).getByText('Booked')).toBeInTheDocument();
        expect(row).not.toHaveTextContent(/Played|Cancelled/);
      });
    });
  });

  it('"Played" never lists a booking that has not ended yet', async () => {
    const urls = historyRequests();
    const { user } = await open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'Played');
    await waitFor(() => expect(urls.at(-1)!.searchParams.getAll('outcome')).toEqual(['played']));
    await waitFor(() => {
      const rows = bodyRows(screen.getByRole('table', HISTORY_TABLE));
      expect(rows.length).toBeGreaterThan(0);
      rows.forEach((row) => {
        expect(within(row).getByText('Played')).toBeInTheDocument();
        expect(within(row).queryByText('Booked')).not.toBeInTheDocument();
      });
    });
  });

  it("shows the student's name from the API's student_name, and no programme", async () => {
    const { table } = await open();
    const row = bodyRows(table)[0];
    expect(within(row).getByRole('button', { name: /: show only their bookings$/ })).toBeVisible();
    expect(within(row).queryByText('undefined')).not.toBeInTheDocument();
    expect(table).not.toHaveTextContent(/BTech|programme/i);
  });

  it('gives each student-name button a 44 px touch target without making the row taller (#92 finding 3)', async () => {
    const { table } = await open();
    const buttons = within(table).getAllByRole('button', { name: /: show only their bookings$/ });
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      // The text line is 24 px; an invisible ::before reaches 10 px above and below it (inside
      // the cell's 12 px padding), as the small Button does. At least 44 px wide for short names.
      expect(button).toHaveClass(
        'relative',
        'min-w-11',
        'before:absolute',
        'before:inset-x-0',
        'before:-inset-y-2.5',
        "before:content-['']",
      );
      expect(button).not.toHaveClass('min-h-11');
    }
  });

  it('rows show when, court, student and what happened: no no-show or programme line', async () => {
    const { table } = await open('super_admin');
    for (const row of bodyRows(table)) {
      expect(row).toHaveTextContent(/Played|Booked|Cancelled by (student|office)/);
      expect(row).not.toHaveTextContent(/no-show|programme|BTech|admission|year/i);
    }
  });

  it('searches (debounced, trimmed) and says "Nothing found" for no match', async () => {
    const urls = historyRequests();
    const { user } = await open();
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), '  zz%_no-such  ');
    expect(await screen.findByText('Nothing found')).toBeVisible();
    expect(urls.at(-1)!.searchParams.get('q')).toBe('zz%_no-such');
    // One request for the final text, not one per keystroke.
    expect(urls.filter((u) => u.searchParams.get('q')).length).toBe(1);
  });

  it("shows one student's summary after clicking their name, and goes back to everyone", async () => {
    const { user, table } = await open();
    const nameButton = within(bodyRows(table)[0]).getByRole('button', {
      name: /: show only their bookings$/,
    });
    const name = nameButton.textContent.replace(': show only their bookings', '');
    await user.click(nameButton);
    expect(await screen.findByText(/^\d+ bookings? · \d+ played · \d+ cancelled /)).toBeVisible();
    expect(screen.queryByText(/no-show/i)).not.toBeInTheDocument();
    expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Show everyone' }));
    expect(screen.queryByRole('button', { name: 'Show everyone' })).not.toBeInTheDocument();
  });

  it('flags a custom range whose first date is after the last', async () => {
    const { user } = await open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Dates' }), 'custom');
    const from = screen.getByLabelText('From');
    await user.clear(from);
    await user.type(from, '2026-12-11');
    const to = screen.getByLabelText('To');
    await user.clear(to);
    await user.type(to, '2026-12-01');
    expect(await screen.findByText('The first date is after the last date.')).toBeVisible();
  });

  it('pages with "Show more" through a long history', async () => {
    const template = db.bookings.find((b) => b.booking_date === '2026-12-11')!;
    for (let i = 0; i < 80; i += 1) db.bookings.push({ ...template, id: `bulk-${i}` });
    const { user } = await open();
    expect(screen.getByText(/^Showing 25 of \d+ this week$/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText(/^Showing 50 of \d+ this week$/)).toBeInTheDocument();
  });

  it('downloads the spreadsheet with the same filters', async () => {
    const urls = historyRequests();
    const createUrl = vi.fn(() => 'blob:csv');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = createUrl;
    URL.revokeObjectURL = vi.fn();
    const { user } = await open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'Played');
    await user.click(screen.getByRole('button', { name: 'Download spreadsheet' }));
    expect(await screen.findByText('Spreadsheet downloaded.')).toBeVisible();
    const csv = urls.find((u) => u.searchParams.get('format') === 'csv')!;
    expect(csv.searchParams.getAll('outcome')).toEqual(['played']);
    expect(csv.searchParams.get('from_date')).toBe('2026-12-07');
    expect(csv.searchParams.has('page')).toBe(false);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('sends a search typed a moment before Download, without waiting for the debounce', async () => {
    const urls = historyRequests();
    URL.createObjectURL = vi.fn(() => 'blob:csv');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { user } = await open();
    // Typed and tapped in one breath: the list's own 300 ms debounce has not settled yet.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: ' Badm ' },
    });
    await user.click(screen.getByRole('button', { name: 'Download spreadsheet' }));
    expect(await screen.findByText('Spreadsheet downloaded.')).toBeVisible();
    const csv = urls.find((u) => u.searchParams.get('format') === 'csv')!;
    expect(csv.searchParams.get('q')).toBe('Badm');
  });

  it('keeps the page and says so plainly when the history or the download fails', async () => {
    server.use(
      http.get(api('/admin/bookings/history'), () =>
        HttpResponse.json(
          { error_code: 'SERVER_ERROR', message: 'psycopg OperationalError' },
          { status: 500 },
        ),
      ),
    );
    renderApp('/admin/history', { persona: 'admin' });
    expect(await screen.findByText("We couldn't load the history")).toBeVisible();
    expect(screen.getByText('Something went wrong on our side. Please try again.')).toBeVisible();
    expect(screen.queryByText(/psycopg/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('downloads Excel, filtered by court, with the xlsx format', async () => {
    const urls = historyRequests();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { user } = await open();
    const venue = db.venues[0];
    await user.selectOptions(screen.getByRole('combobox', { name: 'Court' }), String(venue.id));
    await waitFor(() => expect(urls.at(-1)!.searchParams.get('venue_id')).toBe(String(venue.id)));
    await user.click(screen.getByRole('button', { name: 'Download Excel' }));
    expect(await screen.findByText('Excel file downloaded.')).toBeVisible();
    const xlsx = urls.find((u) => u.searchParams.get('format') === 'xlsx')!;
    expect(xlsx.searchParams.get('venue_id')).toBe(String(venue.id));
    expect(xlsx.searchParams.has('page_size')).toBe(false);
  });

  it('says which sport each court belongs to while every sport is listed', async () => {
    const { user } = await open();
    const court = screen.getByRole('combobox', { name: 'Court' });
    const optionLabels = () =>
      within(court)
        .getAllByRole('option')
        .map((o) => o.textContent);

    await waitFor(() => expect(optionLabels().length).toBeGreaterThan(1));
    const allLabels = optionLabels();
    expect(allLabels[0]).toBe('All courts');
    expect(allLabels).toContain('Badminton · Court 1');
    expect(allLabels).toContain('Squash · Court 1');
    expect(new Set(allLabels).size).toBe(allLabels.length);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Sport' }), '1');
    await waitFor(() => expect(optionLabels()).toContain('Court 1'));
    expect(optionLabels()).not.toContain('Badminton · Court 1');
    expect(optionLabels()).not.toContain('Squash · Court 1');
  });

  it('shows the server sentence when an export is too big, and a plain one when rate limited', async () => {
    const { user } = await open();
    server.use(
      http.get(api('/admin/bookings/history'), ({ request }) =>
        new URL(request.url).searchParams.get('format') === 'csv'
          ? HttpResponse.json(
              {
                error_code: 'VALIDATION_ERROR',
                message: 'That is more than 100,000 bookings. Choose a shorter date range.',
              },
              { status: 422 },
            )
          : HttpResponse.json(
              { error_code: 'RATE_LIMITED', message: 'slow down' },
              { status: 429 },
            ),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Download spreadsheet' }));
    expect(await screen.findByText(/more than 100,000 bookings/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Download Excel' }));
    expect(await screen.findByText(/Too many tries/)).toBeVisible();
  });

  it('writes the ID-check reason code in words and shows staff-typed reasons as written', async () => {
    const [a, b] = db.bookings.filter(
      (x) => x.booking_date >= '2026-12-07' && x.booking_date <= '2026-12-11',
    );
    Object.assign(a, { status: 'CANCELLED_BY_ADMIN', cancellation_reason: 'VERIFICATION_EXPIRED' });
    Object.assign(b, { status: 'CANCELLED_BY_ADMIN', cancellation_reason: 'Court flooded' });
    const { user } = await open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'Cancelled');
    await waitFor(() =>
      bodyRows(screen.getByRole('table', HISTORY_TABLE)).forEach((row) =>
        expect(row).toHaveTextContent(/Cancelled by (student|office)/),
      ),
    );
    expect((await screen.findAllByText('ID check ended'))[0]).toBeVisible();
    expect(screen.getByText('Court flooded')).toBeVisible();
    expect(screen.queryByText('VERIFICATION_EXPIRED')).not.toBeInTheDocument();
  });
});

describe('History & export: decisions and attacks (#90 audit)', () => {
  afterEach(() => server.events.removeAllListeners());

  const analyticsRequests = () => {
    const urls: URL[] = [];
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/admin/analytics')) urls.push(url);
    });
    return urls;
  };

  it('a 401 during the download signs the user out, like every other request', async () => {
    const { user, router } = await open();
    server.use(
      http.get(api('/admin/bookings/history'), ({ request }) =>
        new URL(request.url).searchParams.get('format') === 'csv'
          ? HttpResponse.json(
              { error_code: 'UNAUTHENTICATED', message: 'Your session has ended.' },
              { status: 401 },
            )
          : undefined,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Download spreadsheet' }));
    // Signed out: back to the sign-in page, which brings them back here afterwards.
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toContain('next=');
  });

  it('never sends a reversed custom range, and turns the downloads off until it is fixed', async () => {
    const urls = historyRequests();
    const { user } = await open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Dates' }), 'custom');
    const from = screen.getByLabelText('From');
    await user.clear(from);
    await user.type(from, '2026-12-11');
    const to = screen.getByLabelText('To');
    await user.clear(to);
    await user.type(to, '2026-12-01');
    expect(await screen.findByText('The first date is after the last date.')).toBeVisible();
    expect(
      urls.some(
        (u) => (u.searchParams.get('from_date') ?? '') > (u.searchParams.get('to_date') ?? '~'),
      ),
    ).toBe(false);
    expect(screen.getByRole('button', { name: 'Download spreadsheet' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download Excel' })).toBeDisabled();
    expect(screen.queryByText("We couldn't load the history")).not.toBeInTheDocument();
  });

  it('shows an anonymised student as "Deleted student", never the tombstone address', async () => {
    // The newest booking this week: the first row of the table.
    const booking = db.bookings
      .filter((b) => b.booking_date >= '2026-12-07' && b.booking_date <= '2026-12-11')
      .sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time))[0];
    const student = db.users.find((u) => u.id === booking.user_id)!;
    const tombstone = 'deleted-0b6f3c1e-9f2a-4c1d-8e7a-3b5d2c1a0f9e@invalid';
    Object.assign(student, { full_name: null, email: tombstone });
    const { table } = await open();
    expect(within(table).getAllByText('Deleted student').length).toBeGreaterThan(0);
    expect(screen.queryByText(tombstone)).not.toBeInTheDocument();
  });

  it("adds the student's games played to their summary", async () => {
    const { user, table } = await open();
    await user.click(
      within(bodyRows(table)[0]).getByRole('button', { name: /: show only their bookings$/ }),
    );
    expect(await screen.findByText(/\d+ played/)).toBeVisible();
  });

  it('shows exactly three charts (bookings per month, use by court, busiest hours), each with a table', async () => {
    const urls = analyticsRequests();
    renderApp('/admin/history', { persona: 'admin' });
    const charts = await screen.findByRole('region', { name: /Bookings over the last 12 months/ });
    const figures = await within(charts).findAllByRole('figure');
    expect(figures).toHaveLength(3);
    expect(within(charts).getByRole('heading', { name: 'Bookings per month' })).toBeVisible();
    expect(within(charts).getByRole('heading', { name: 'Use by court' })).toBeVisible();
    expect(within(charts).getByRole('heading', { name: 'Busiest hours' })).toBeVisible();
    // Every chart has its numbers as a real table (read by screen readers, shown on request).
    for (const figure of figures) {
      const table = within(figure).getByRole('table');
      expect(table).toBeInTheDocument();
      // `sr-only` alone: with `w-full` too, `w-full` wins and the hidden table stretched the page.
      expect(table).toHaveClass('sr-only');
      expect(table).not.toHaveClass('w-full');
      // The wrapper is the table's containing block, so it can clip the hidden table.
      const wrapper = table.parentElement!;
      expect(wrapper).toHaveClass('relative', 'overflow-hidden', 'min-w-0');
    }
    const months = within(figures[0]).getByRole('table');
    expect(within(months).getAllByRole('row')).toHaveLength(1 + 12);
    expect(within(months).getByRole('rowheader', { name: 'January 2026' })).toBeInTheDocument();
    expect(within(months).getByRole('rowheader', { name: 'December 2026' })).toBeInTheDocument();
    const last = urls.at(-1)!;
    expect(last.searchParams.get('from_date')).toBe('2026-01-01');
    expect(last.searchParams.get('to_date')).toBe('2026-12-11');
    // No tiles or other charts beyond the three decided ones (G26/H26).
    expect(screen.queryByText('Students who booked')).not.toBeInTheDocument();
  });

  it('lets anyone open a chart as a visible table', async () => {
    const { user } = renderApp('/admin/history', { persona: 'admin' });
    const toggle = await screen.findByRole('button', {
      name: /Show the numbers for Busiest hours/,
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const figure = toggle.closest('figure')!;
    const table = within(figure).getByRole('table');
    expect(table).toHaveClass('sr-only');
    expect(table).not.toHaveClass('w-full');
    const wrapper = table.parentElement!;
    expect(wrapper).toHaveClass('relative', 'overflow-hidden', 'min-w-0');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(table).not.toHaveClass('sr-only');
    expect(table).toHaveClass('w-full');
    expect(wrapper).toHaveClass('overflow-x-auto', 'min-w-0');
    expect(wrapper).not.toHaveClass('relative', 'overflow-hidden');
  });

  it('copes with a year of zeros: no division by zero, a plain sentence, zeros in the tables', async () => {
    server.use(
      http.get(api('/admin/analytics'), ({ request }) => {
        const p = new URL(request.url).searchParams;
        return HttpResponse.json({
          from_date: p.get('from_date'),
          to_date: p.get('to_date'),
          pending_approvals_count: 0,
          totals: { bookings: 0, played: 0, cancellations: 0 },
          monthly: [],
          by_court: [
            {
              venue_id: 1,
              venue_name: 'Court 1',
              sport_name: 'Badminton',
              capacity: 1,
              bookings: 0,
              booked_minutes: 0,
              available_minutes: 0,
              utilization_pct: 0,
            },
          ],
          by_hour: [],
          by_weekday: [],
          peak_hours: [],
          low_usage_hours: [],
          utilization_pct: 0,
          active_users: 0,
          new_users: 0,
        });
      }),
    );
    renderApp('/admin/history', { persona: 'admin' });
    expect(await screen.findByText('No bookings in these 12 months yet.')).toBeVisible();
    const figures = screen.getAllByRole('figure');
    expect(figures).toHaveLength(3);
    expect(within(figures[1]).getByRole('cell', { name: '0%' })).toBeInTheDocument();
    expect(document.body.innerHTML).not.toMatch(/NaN|Infinity/);
  });

  it('keeps the page when the charts fail, with a retry', async () => {
    server.use(http.get(api('/admin/analytics'), () => HttpResponse.error()));
    renderApp('/admin/history', { persona: 'admin' });
    expect(await screen.findByText("We couldn't load the charts")).toBeVisible();
    expect(await screen.findByRole('table', { name: /Bookings this week/ })).toBeInTheDocument();
  });

  it('treats any failure of the built GET /admin/analytics (#73) as a chart error with a retry', async () => {
    let calls = 0;
    server.use(
      http.get(api('/admin/analytics'), () => {
        calls += 1;
        return HttpResponse.json(
          { error_code: 'NOT_FOUND', message: "We couldn't find that." },
          { status: 404 },
        );
      }),
    );
    const { user } = renderApp('/admin/history', { persona: 'admin' });
    expect(await screen.findByText("We couldn't load the charts")).toBeVisible();
    expect(screen.queryByText(/aren't ready yet/)).not.toBeInTheDocument();
    expect(screen.queryByRole('figure')).not.toBeInTheDocument();
    const before = calls;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(calls).toBeGreaterThan(before));
  });

  it('draws the real response: opening hours with zero bookings stay in Busiest hours', async () => {
    server.use(
      http.get(api('/admin/analytics'), ({ request }) => {
        const p = new URL(request.url).searchParams;
        return HttpResponse.json(
          {
            from_date: p.get('from_date'),
            to_date: p.get('to_date'),
            pending_approvals_count: 0,
            totals: { bookings: 3, played: 3, cancellations: 1 },
            monthly: [
              {
                month: '2026-11',
                bookings: 3,
                cancellations: 1,
                active_users: 2,
                new_users: 0,
              },
            ],
            by_court: [
              {
                venue_id: 1,
                venue_name: 'Court 1',
                sport_name: 'Badminton',
                capacity: 1,
                bookings: 3,
                booked_minutes: 180,
                available_minutes: 720,
                utilization_pct: 25.0,
              },
            ],
            by_hour: Array.from({ length: 12 }, (_, i) => ({
              hour: 8 + i,
              bookings: i === 9 ? 3 : 0,
            })),
            by_weekday: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, bookings: 0 })),
            peak_hours: [17],
            low_usage_hours: [8, 9, 10],
            utilization_pct: 25.0,
            active_users: 2,
            new_users: 0,
          },
          { headers: { 'Cache-Control': 'no-store' } },
        );
      }),
    );
    renderApp('/admin/history', { persona: 'admin' });
    const hoursFigure = (await screen.findByRole('heading', { name: 'Busiest hours' })).closest(
      'figure',
    )!;
    const rows = within(within(hoursFigure).getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(1 + 12);
    expect(within(hoursFigure).getByText(/Busiest: 5–6 PM\./)).toBeInTheDocument();
    expect(screen.getByText(/Most used: Badminton · Court 1 \(25%\)/)).toBeInTheDocument();
  });

  it('never says "No court has been used yet" when courts were booked for under 1% of the year', async () => {
    server.use(
      http.get(api('/admin/analytics'), ({ request }) => {
        const p = new URL(request.url).searchParams;
        const court = (venue_id: number, venue_name: string, bookings: number, pct: number) => ({
          venue_id,
          venue_name,
          sport_name: 'Badminton',
          capacity: 1,
          bookings,
          booked_minutes: bookings * 60,
          available_minutes: 251_280,
          utilization_pct: pct,
        });
        return HttpResponse.json({
          from_date: p.get('from_date'),
          to_date: p.get('to_date'),
          pending_approvals_count: 0,
          totals: { bookings: 21, played: 21, cancellations: 0 },
          monthly: [],
          by_court: [
            court(1, 'Court 1', 0, 0),
            court(2, 'Court 2', 14, 0.3),
            court(3, 'Court 3', 7, 0.2),
          ],
          by_hour: [{ hour: 17, bookings: 21 }],
          by_weekday: [],
          peak_hours: [17],
          low_usage_hours: [17],
          utilization_pct: 0.2,
          active_users: 3,
          new_users: 0,
        });
      }),
    );
    renderApp('/admin/history', { persona: 'admin' });
    const courts = (await screen.findByRole('heading', { name: 'Use by court' })).closest(
      'figure',
    )!;
    expect(within(courts).queryByText(/No court has been used yet/)).not.toBeInTheDocument();
    expect(within(courts).getByText(/Most used: Badminton · Court 2 \(under 1%\)/)).toBeVisible();
    const row = within(within(courts).getByRole('table')).getByRole('row', { name: /Court 2/ });
    expect(within(row).getByRole('cell', { name: 'under 1%' })).toBeInTheDocument();
  });

  it('caps the search at 100 characters, as the API does (a longer one is a 422)', async () => {
    const urls = historyRequests();
    const { user } = await open();
    const search = screen.getByRole('searchbox', { name: 'Search' });
    expect(search).toHaveAttribute('maxLength', '100');
    await user.click(search);
    await user.paste('a'.repeat(150));
    expect((search as HTMLInputElement).value).toHaveLength(100);
    await waitFor(() => expect(urls.at(-1)!.searchParams.get('q')).toHaveLength(100));
    expect(screen.queryByText("We couldn't load the history")).not.toBeInTheDocument();
  });
});

/* Raters 22 Dec 2026 (a11y A9, desktop D7/D8/D9/D10, tablet T06/T07, android A9/A10/A11). */
describe('History & export — rater fixes', () => {
  afterEach(() => server.events.removeAllListeners());

  it('three quick clicks on a download send one request and save one file', async () => {
    const urls = historyRequests();
    URL.createObjectURL = vi.fn(() => 'blob:csv');
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await open();
    const button = screen.getByRole('button', { name: 'Download spreadsheet' });

    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);

    expect(await screen.findByText('Spreadsheet downloaded.')).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(urls.filter((u) => u.searchParams.get('format') === 'csv')).toHaveLength(1);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('a reversed range is said once, under both dates, and marks both invalid', async () => {
    const { user } = await open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Dates' }), 'custom');
    const from = screen.getByLabelText('From');
    const to = screen.getByLabelText('To');
    fireEvent.change(from, { target: { value: '2026-12-11' } });
    fireEvent.change(to, { target: { value: '2026-12-01' } });

    const error = await screen.findByText('The first date is after the last date.');
    expect(screen.getAllByText('The first date is after the last date.')).toHaveLength(1);
    expect(from).toBeInvalid();
    expect(to).toBeInvalid();
    expect(from).toHaveAccessibleDescription(/first date is after/);
    // Below the pair: after both inputs in the page, so neither is pushed out of line.
    expect(to.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('upcoming dates can be picked: the last date has no "today" ceiling', async () => {
    const { user } = await open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Dates' }), 'custom');
    expect(screen.getByLabelText('To')).not.toHaveAttribute('max');
  });

  it('the table keeps sensible columns: times never split from AM / PM, headers stay on top', async () => {
    const { table } = await open();
    const header = within(table).getByRole('columnheader', { name: 'When' });
    expect(header.className).toMatch(/sticky/);
    expect(header).toHaveClass('whitespace-nowrap');
    const firstWhen = within(bodyRows(table)[0]).getAllByRole('cell')[0];
    expect(firstWhen.textContent).toMatch(/\d:\d\d\u00a0(AM|PM)/);
    expect(table.querySelector('colgroup')).not.toBeNull();
  });

  // Review of #354 (H3, 23 Dec 2026): the fixed columns (md:table-fixed) cannot grow, so an
  // unbroken court name, email or reason must break inside its cell instead of pushing the page
  // sideways at tablet widths (the browser check is e2e/history-table-wrap.spec.ts).
  it('breaks a long unbroken court name, email or reason inside its fixed column', async () => {
    const court = `Court${'X'.repeat(80)}`;
    const email = `${'w'.repeat(80)}@ahduni.edu.in`;
    const reason = `Reason${'r'.repeat(120)}`;
    for (const venue of db.venues) venue.name = court;
    for (const person of db.users) {
      person.full_name = null;
      person.email = email;
    }
    for (const booking of db.bookings) {
      if (booking.status !== 'CONFIRMED') booking.cancellation_reason = reason;
    }
    const { table } = await open();

    const rows = bodyRows(table);
    const courtCell = within(rows[0]).getAllByRole('cell')[1];
    expect(courtCell).toHaveTextContent(court);
    expect(courtCell).toHaveClass('wrap-anywhere');
    const name = within(rows[0]).getByRole('button', { name: /: show only their bookings$/ });
    expect(name).toHaveTextContent(email);
    expect(name).toHaveClass('wrap-anywhere');
    const reasonText = within(table).getAllByText(reason)[0];
    expect(reasonText).toHaveClass('wrap-anywhere');
    // The "What happened" cell itself breaks too, whatever else ends up in it.
    expect(reasonText.closest('td')).toHaveClass('wrap-anywhere');
  });
});
