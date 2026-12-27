import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditEntry, EmailOutboxItem } from '@/lib/api/types';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { mockNow } from '@/mocks/clock';
import { renderApp } from '@/test/app';

/* Activity log (#71, #90; R4 review) at 2:20 PM IST on Fri 11 Dec 2026, through the real router. */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

let seq = 0;
function row(over: Partial<AuditEntry> = {}): AuditEntry {
  seq += 1;
  return {
    id: `a-${seq}`,
    actor_id: 'u-sonia',
    actor_name: 'Sonia Mehta',
    action_type: 'VENUE_UPDATED',
    target_type: 'venue',
    target_id: '1',
    details: { before: { capacity: 2 }, after: { capacity: 4 } },
    created_at: '2026-12-11T13:05:00+05:30',
    summary: 'Sonia Mehta changed Court 1.',
    ...over,
  };
}

function auditRequests() {
  const urls: URL[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/admin/audit-logs')) urls.push(url);
  });
  return urls;
}

const open = () => renderApp('/admin/audit', { persona: 'super_admin' });
const changes = () => screen.findByRole('list', { name: 'Changes, newest first' });
const items = (list: HTMLElement) => within(list).getAllByRole('listitem');
/** A details line by its whole text (each value sits in a <bdi> of its own). */
const line = (text: string) => (_: string, el: Element | null) =>
  el?.tagName === 'LI' && el.textContent === text;

describe('Activity log', () => {
  it('shows who did what and when, with before → after in words behind "Show details"', async () => {
    db.audit = [
      row({ details: { before: { capacity: 2 }, after: { capacity: 4 }, reason: 'More players' } }),
    ];
    const { user } = open();
    const list = await changes();
    expect(within(list).getByText('Sonia Mehta changed Court 1.')).toBeVisible();
    expect(within(list).getByText('Today, 1:05 PM')).toBeVisible();
    expect(within(list).getByText('Court changed')).toBeVisible();
    // Details are folded away until asked for, so a long log stays readable.
    expect(within(list).queryByText(line('Players per time slot: 2 spots → 4 spots'))).toBeNull();
    const toggle = within(list).getByRole('button', { name: /Show details/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(list).getByText(line('Players per time slot: 2 spots → 4 spots'))).toBeVisible();
    expect(within(list).getByText(line('Reason: More players'))).toBeVisible();
    await user.click(within(list).getByRole('button', { name: /Hide details/ }));
    expect(within(list).queryByText(line('Reason: More players'))).toBeNull();
    expect(screen.getByText('1 change')).toBeInTheDocument();
  });

  it('shows a system action (no staff member) as "System (automatic)" instead of crashing', async () => {
    db.audit = [
      row({
        actor_id: null,
        actor_name: null,
        action_type: 'VERIFICATION_EXPIRED_SWEEP',
        summary: 'Access ended for 3 students.',
        details: {},
      }),
    ];
    open();
    const list = await changes();
    expect(within(list).getByText('Access ended for 3 students.')).toBeVisible();
    expect(within(list).getByText('System (automatic)')).toBeVisible();
    expect(within(list).getByText('Verification expired sweep')).toBeVisible();
    // Nothing to unfold: no empty "Show details" button.
    expect(within(list).queryByRole('button', { name: /Show details/ })).toBeNull();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
  });

  it('filters by person and dates, and offers to clear when nothing matches', async () => {
    const urls = auditRequests();
    const { user } = open();
    await changes();
    const who = screen.getByRole('combobox', { name: 'Who' });
    await within(who).findByRole('option', { name: /Ravi Kumar/ });
    await user.selectOptions(who, 'u-ravi');
    await user.type(screen.getByLabelText('From'), '2030-01-01');
    expect(await screen.findByText('Nothing matches these filters')).toBeVisible();
    const last = urls.at(-1)!;
    expect(last.searchParams.get('actor_id')).toBe('u-ravi');
    expect(last.searchParams.get('from_date')).toBe('2030-01-01');
    expect(last.searchParams.has('action_type')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await changes()).toBeVisible();
    // The button went with the filters: focus is in the search box, not <body> (round 3).
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveFocus();
    expect(screen.getByRole('combobox', { name: 'Who' })).toHaveValue('');
    expect(screen.getByLabelText('From')).toHaveValue('');
  });

  it('has no "What" (kind of change) filter', async () => {
    open();
    await changes();
    expect(screen.queryByRole('combobox', { name: 'What' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('What')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /What:/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
  });

  it('is open to an Admin too', async () => {
    renderApp('/admin/audit', { persona: 'admin' });
    expect(await changes()).toBeVisible();
    expect(screen.queryByText("You don't have access to this page")).not.toBeInTheDocument();
  });

  it('blames the search, not the dates, when a search matches nothing', async () => {
    const { user } = open();
    await changes();
    await user.type(screen.getByLabelText('Search'), 'zzzz');
    expect(await screen.findByText('Nothing matches your search')).toBeVisible();
    expect(screen.getByText('Check the spelling, or clear the search.')).toBeVisible();
    expect(screen.queryByText('Try other dates or "Everyone".')).not.toBeInTheDocument();
  });

  it('says "No changes yet" on an empty log, without a clear button', async () => {
    db.audit = [];
    open();
    expect(await screen.findByText('No changes yet')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });

  it('pages through a long log 25 at a time with Next and Previous', async () => {
    const urls = auditRequests();
    db.audit = Array.from({ length: 60 }, (_, i) =>
      row({
        id: `a-${i}`,
        summary: `Change number ${i}`,
        created_at: `2026-12-11T${String(10 + (i % 4)).padStart(2, '0')}:00:00+05:30`,
      }),
    );
    const { user } = open();
    expect(await screen.findByText('Showing 1–25 of 60')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Showing 26–50 of 60')).toBeInTheDocument();
    expect(urls.at(-1)!.searchParams.get('page')).toBe('2');
    expect(items(await changes())).toHaveLength(25);
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Showing 51–60 of 60')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(await screen.findByText('Showing 26–50 of 60')).toBeInTheDocument();
  });

  it('handles 10,000 rows: one page in the page, a readable total, and a new filter starts at page 1', async () => {
    const urls = auditRequests();
    server.use(
      http.get(api('/admin/audit-logs'), ({ request }) => {
        const p = new URL(request.url).searchParams;
        const page = Number(p.get('page') ?? 1);
        const size = Number(p.get('page_size') ?? 25);
        return HttpResponse.json({
          items: Array.from({ length: size }, (_, i) =>
            row({ id: `big-${page}-${i}`, summary: `Big change ${(page - 1) * size + i}` }),
          ),
          total: 10_000,
          page,
          page_size: size,
        });
      }),
    );
    const { user } = open();
    expect(await screen.findByText('Showing 1–25 of 10,000')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 400')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Page 2 of 400')).toBeInTheDocument();
    expect(items(await changes())).toHaveLength(25);
    await user.type(screen.getByLabelText('From'), '2026-12-01');
    await waitFor(() => expect(urls.at(-1)!.searchParams.get('from_date')).toBe('2026-12-01'));
    expect(urls.at(-1)!.searchParams.get('page')).toBe('1');
  });

  it('renders long, RTL and emoji names and summaries as plain text (no HTML), in their own direction', async () => {
    const long = 'Z'.repeat(300);
    db.audit = [
      row({
        actor_name: 'زينب خان 🏸',
        summary: '<img src=x onerror=alert(1)> renamed a court',
        details: { reason: 'السبب: الملعب مغلق للصيانة' },
      }),
      row({ actor_name: long, summary: long }),
    ];
    const { user } = open();
    expect(await screen.findByText('<img src=x onerror=alert(1)> renamed a court')).toBeVisible();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(screen.getAllByText(long).length).toBeGreaterThan(0);
    expect(screen.getByText('زينب خان 🏸')).toHaveAttribute('dir', 'auto');
    await user.click(screen.getAllByRole('button', { name: /Show details/ })[0]);
    expect(screen.getByText('السبب: الملعب مغلق للصيانة')).toHaveAttribute('dir', 'auto');
  });

  it('keeps the page with a retry when the log fails to load', async () => {
    server.use(http.get(api('/admin/audit-logs'), () => HttpResponse.error()));
    const { user } = open();
    expect(await screen.findByText("We couldn't load the activity log")).toBeVisible();
    server.resetHandlers();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(screen.getByRole('list', { name: 'Changes, newest first' })).toBeVisible(),
    );
  });
});

describe('Activity log: who did it (G32 actor role) and readable rows (R4)', () => {
  it("shows the actor's role at the time when the API sends it", async () => {
    // Sonia is a Super admin now, but this row says she was a Reception admin then.
    db.audit = [row({ actor_role: 'reception_admin' as never })];
    open();
    const list = await changes();
    expect(within(list).getByText('Sonia Mehta')).toBeVisible();
    expect(within(list).getByText('Reception admin')).toBeVisible();
    expect(within(list).queryByText('Super admin')).toBeNull();
  });

  it("falls back to the actor's current role when the API sends none", async () => {
    server.use(
      http.get(api('/admin/audit-logs'), () =>
        HttpResponse.json({
          items: [
            {
              ...row({ actor_id: 'u-ravi', actor_name: 'Ravi Kumar' }),
              actor_role: undefined,
            },
          ],
          total: 1,
          page: 1,
          page_size: 25,
        }),
      ),
    );
    open();
    const list = await changes();
    expect(await within(list).findByText('Admin')).toBeVisible();
  });

  it('names a student acting for themselves (terms accepted) as a Student', async () => {
    db.audit = [
      row({
        actor_id: 'u-student-approved',
        actor_name: 'Aisha Khan',
        actor_role: 'student',
        action_type: 'TERMS_ACCEPTED',
        summary: 'Aisha Khan accepted the terms and conditions',
        details: { after: { terms_version: '2026-12-01' } },
      }),
    ];
    open();
    const list = await changes();
    expect(within(list).getByText('Student')).toBeVisible();
    expect(within(list).getByText('Terms accepted')).toBeVisible();
  });

  it('shows an anonymised (deleted) person as "Deleted user", never the tombstone address', async () => {
    const tombstone = 'deleted-0b6f3c1e-9f2a-4c1d-8e7a-3b5d2c1a0f9e@invalid';
    db.audit = [
      row({
        actor_id: 'u-gone',
        actor_name: null,
        actor_email: tombstone,
        actor_role: 'student',
        action_type: 'TERMS_ACCEPTED',
        summary: `${tombstone} accepted the terms and conditions`,
        details: {},
      }),
      row({ summary: `Sonia Mehta approved ${tombstone}'s ID`, target_label: tombstone }),
    ];
    open();
    const list = await changes();
    expect(within(list).getByText('Deleted user')).toBeVisible();
    expect(
      within(list).getByText('A deleted user accepted the terms and conditions'),
    ).toBeVisible();
    expect(within(list).getByText("Sonia Mehta approved a deleted user's ID")).toBeVisible();
    expect(list.textContent).not.toContain('@invalid');
  });

  it('shows the email of a staff member who has not signed in yet (no name on file)', async () => {
    db.audit = [
      row({
        actor_id: 'u-kunal',
        actor_name: null,
        actor_email: 'kunal.shah@ahduni.edu.in',
        actor_role: 'view_only' as never,
      }),
    ];
    open();
    const list = await changes();
    expect(within(list).getByText('kunal.shah@ahduni.edu.in')).toBeVisible();
    expect(within(list).getByText('View only')).toBeVisible();
  });

  it('reads times in IST across midnight, and adds the year for older rows', async () => {
    db.audit = [
      // 18:45 UTC on the 10th is 12:15 AM IST on the 11th: today, not yesterday.
      row({ id: 'a-midnight', summary: 'Just after midnight', created_at: '2026-12-10T18:45:00Z' }),
      // 18:15 UTC on the 10th is 11:45 PM IST on the 10th.
      row({ id: 'a-late', summary: 'Late last night', created_at: '2026-12-10T18:15:00Z' }),
      row({ id: 'a-old', summary: 'Last year', created_at: '2025-11-03T10:00:00+05:30' }),
    ];
    open();
    const list = await changes();
    const [midnight, late, old] = items(list);
    expect(within(midnight).getByText('Today, 12:15 AM')).toBeVisible();
    expect(within(late).getByText('Yesterday, 11:45 PM')).toBeVisible();
    expect(within(old).getByText('Mon 3 Nov 2025, 10:00 AM')).toBeVisible();
    expect(within(old).getByText('Mon 3 Nov 2025, 10:00 AM').closest('time')).toHaveAttribute(
      'title',
      'Monday 3 November 2025, 10:00 AM IST',
    );
  });

  it('writes details in words: dates, times, hidden values, nested values and ids, never JSON', async () => {
    db.audit = [
      row({
        action_type: 'VERIFICATION_UPDATED',
        summary: "Sonia Mehta updated Aarav Patel's access end date",
        details: {
          before: { verified_until: '2026-12-31' },
          after: { verified_until: '2027-06-30' },
          source: 'manual',
          request_id: 'req-12345678abcdef',
        },
      }),
      row({
        action_type: 'SETTINGS_UPDATED',
        summary: 'Sonia Mehta changed booking rules: opening time',
        details: {
          before: { opening_time: '08:00', closing_time: '20:00' },
          after: { opening_time: '08:30', closing_time: '20:00' },
          effective_at: '2026-12-11T14:20:00+05:30',
        },
      }),
      row({
        action_type: 'STAFF_REMOVED',
        summary: 'Sonia Mehta removed Ravi Kumar from staff',
        details: {
          before: { role: 'reception_admin', secret_token: '[REDACTED]' },
          after: { role: 'student' },
          cancelled_booking_ids: ['b-1', 'b-2', 'b-3'],
          odd: { nested: { deeper: 'value' } },
        },
      }),
    ];
    const { user } = open();
    const list = await changes();
    for (const button of within(list).getAllByRole('button', { name: /Show details/ })) {
      await user.click(button);
    }
    expect(
      within(list).getByText(line('Can book until: Thu 31 Dec 2026 → Wed 30 Jun 2027')),
    ).toBeVisible();
    expect(within(list).getByText(line('End date: set by hand'))).toBeVisible();
    expect(within(list).getByText(line('Courts open from: 8:00 AM → 8:30 AM'))).toBeVisible();
    expect(within(list).getByText(line('Courts close at: 8:00 PM (unchanged)'))).toBeVisible();
    expect(within(list).getByText(line('Takes effect: Fri 11 Dec 2026, 2:20 PM'))).toBeVisible();
    expect(within(list).getByText(line('Role: Reception admin → Student'))).toBeVisible();
    expect(within(list).getByText(line('Secret token was hidden'))).toBeVisible();
    expect(within(list).getByText(line('Bookings cancelled: 3'))).toBeVisible();
    expect(within(list).getByText(line('Reference: req-1234'))).toBeVisible();
    expect(list.textContent).not.toMatch(/[{}]|\[REDACTED\]|"/);
  });

  it('ignores before/after that are not objects (older or hand-written rows) instead of printing letters', async () => {
    db.audit = [
      row({
        details: { before: 'abc' as never, after: ['x'] as never, reason: 'kept' },
      }),
    ];
    const { user } = open();
    const list = await changes();
    await user.click(within(list).getByRole('button', { name: /Show details/ }));
    expect(within(list).getByText(line('Reason: kept'))).toBeVisible();
    expect(within(list).queryByText(/^0:|^1:/)).toBeNull();
  });
});

describe('Activity log: filters that cannot go wrong (R4 attacks)', () => {
  it('never sends a reversed date range: it says so beside the dates instead', async () => {
    const urls = auditRequests();
    const { user } = open();
    await changes();
    await user.type(screen.getByLabelText('From'), '2026-12-11');
    await user.type(screen.getByLabelText('To'), '2026-12-01');
    expect(await screen.findByText('The first date is after the last date.')).toBeVisible();
    expect(
      urls.some(
        (u) =>
          u.searchParams.get('from_date') === '2026-12-11' &&
          u.searchParams.get('to_date') === '2026-12-01',
      ),
    ).toBe(false);
    expect(screen.queryByText("We couldn't load the activity log")).toBeNull();
  });

  it('gives the dates half the filter row on a desktop, so the year is not cut off', async () => {
    // Browser check at 1366 px: in a quarter of the row each date box was ~125 px wide and read
    // "12/14/202", and the range error squeezed the To box below the From box. jsdom has no
    // layout, so this pins the grid spans: Search | Who, then Dates, half the row.
    open();
    await changes();
    const dates = screen.getByRole('group', { name: 'Dates' });
    expect(dates).toContainElement(screen.getByLabelText('From'));
    expect(dates).toContainElement(screen.getByLabelText('To'));
    expect(dates.className).toMatch(/(^|\s)sm:col-span-2(\s|$)/);
    expect(dates.className).not.toMatch(/lg:col-span-1/);
    const who = screen.getByRole('combobox', { name: 'Who' }).closest('.sm\\:col-span-2');
    expect(who).not.toBeNull();
  });

  it('searches from 2 characters (trimmed), and explains a 1-character search', async () => {
    const urls = auditRequests();
    const { user } = open();
    await changes();
    const search = screen.getByRole('searchbox', { name: 'Search' });
    await user.type(search, ' R ');
    expect(await screen.findByText('Type at least 2 characters to search.')).toBeVisible();
    expect(urls.some((u) => u.searchParams.has('q'))).toBe(false);
    await user.clear(search);
    await user.type(search, '  Ravi ');
    await waitFor(() => expect(urls.at(-1)!.searchParams.get('q')).toBe('Ravi'));
    const list = await changes();
    await waitFor(() => items(list).forEach((item) => expect(item.textContent).toMatch(/Ravi/)));
  });

  it('caps the search at 100 characters, as the API does', async () => {
    const { user } = open();
    await changes();
    const search = screen.getByRole('searchbox', { name: 'Search' });
    expect(search).toHaveAttribute('maxLength', '100');
    await user.click(search);
    await user.paste('a'.repeat(150));
    expect((search as HTMLInputElement).value).toHaveLength(100);
  });

  it('lists staff in the "Who" filter by name with their role, and filters by actor', async () => {
    const urls = auditRequests();
    const { user } = open();
    await changes();
    const who = screen.getByRole('combobox', { name: 'Who' });
    expect(within(who).getByRole('option', { name: 'Ravi Kumar (Admin)' })).toBeInTheDocument();
    await user.selectOptions(who, 'u-ravi');
    await waitFor(() => expect(urls.at(-1)!.searchParams.get('actor_id')).toBe('u-ravi'));
  });

  it('reads the real GET /admin/staff shape ({ items }) for "Who" instead of crashing', async () => {
    // backend/app/schemas/staff.py StaffList: the API wraps the members in `items`.
    server.use(
      http.get(api('/admin/staff'), () =>
        HttpResponse.json({
          items: [
            {
              id: 'u-ravi',
              email: 'ravi.k@ahduni.edu.in',
              full_name: 'Ravi Kumar',
              role: 'admin',
              last_sign_in_at: null,
              created_at: '2026-01-01T10:00:00+05:30',
              pending_first_sign_in: false,
              is_self: false,
              is_last_super_admin: false,
              upcoming_bookings_count: 0,
            },
          ],
        }),
      ),
    );
    open();
    await changes();
    const who = screen.getByRole('combobox', { name: 'Who' });
    expect(
      await within(who).findByRole('option', { name: 'Ravi Kumar (Admin)' }),
    ).toBeInTheDocument();
  });

  it('stays open for a Super admin who becomes an Admin mid-session (both staff roles read the log)', async () => {
    const { user, router } = open();
    await changes();
    db.users.find((u) => u.id === 'u-sonia')!.role = 'admin';
    await user.type(screen.getByLabelText('From'), '2026-12-01');
    await changes();
    expect(router.state.location.pathname).toBe('/admin/audit');
  });

  it('is not reachable by a student (hidden, and the API says 403)', async () => {
    db.emailOutbox = [failedEmail()];
    renderApp('/admin/audit', { persona: 'student_approved' });
    await waitFor(() => expect(screen.queryByText('Activity log')).not.toBeInTheDocument());
    expect(screen.queryByRole('list', { name: 'Changes, newest first' })).toBeNull();
    expect(screen.queryByText(/couldn't be sent/)).not.toBeInTheDocument();
  });
});

describe('Activity log: download (export, 22 Dec 2026)', () => {
  /** Stops the browser download and records the file name each click would save. */
  function stubDownload() {
    const saved: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download);
    });
    URL.createObjectURL = vi.fn(() => 'blob:activity');
    URL.revokeObjectURL = vi.fn();
    return { click, saved };
  }

  afterEach(() => vi.restoreAllMocks());

  it.each(['super_admin', 'admin'] as const)(
    'offers "Download spreadsheet" and "Download Excel" to a %s',
    async (persona) => {
      renderApp('/admin/audit', { persona });
      await changes();
      expect(screen.getByRole('button', { name: 'Download spreadsheet' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Download Excel' })).toBeEnabled();
    },
  );

  it('downloads the spreadsheet with the current filters and no paging', async () => {
    const urls = auditRequests();
    const { click, saved } = stubDownload();
    const { user } = open();
    await changes();
    const who = screen.getByRole('combobox', { name: 'Who' });
    await within(who).findByRole('option', { name: /Ravi Kumar/ });
    await user.selectOptions(who, 'u-ravi');
    await user.type(screen.getByLabelText('From'), '2026-12-01');
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), ' Ravi ');
    await waitFor(() => expect(urls.at(-1)!.searchParams.get('q')).toBe('Ravi'));
    await user.click(screen.getByRole('button', { name: 'Download spreadsheet' }));
    expect(await screen.findByText('Spreadsheet downloaded.')).toBeVisible();
    const csv = urls.filter((u) => u.searchParams.get('format') === 'csv');
    expect(csv).toHaveLength(1);
    expect(Object.fromEntries(csv[0].searchParams)).toEqual({
      actor_id: 'u-ravi',
      from_date: '2026-12-01',
      q: 'Ravi',
      format: 'csv',
    });
    expect(click).toHaveBeenCalledTimes(1);
    expect(saved).toEqual(['ahmedabad-university-sports-activity_from-2026-12-01.csv']);
  });

  it('sends a search typed a moment before Download, without waiting for the debounce', async () => {
    const urls = auditRequests();
    stubDownload();
    const { user } = open();
    await changes();
    // Typed and tapped in one breath: the list's own 300 ms debounce has not settled yet.
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'Ravi' },
    });
    await user.click(screen.getByRole('button', { name: 'Download spreadsheet' }));
    expect(await screen.findByText('Spreadsheet downloaded.')).toBeVisible();
    const csv = urls.find((u) => u.searchParams.get('format') === 'csv')!;
    expect(csv.searchParams.get('q')).toBe('Ravi');
  });

  it('downloads Excel with the xlsx format, and never sends a 1-character search', async () => {
    const urls = auditRequests();
    const { saved } = stubDownload();
    const { user } = open();
    await changes();
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'R');
    expect(await screen.findByText('Type at least 2 characters to search.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Download Excel' }));
    expect(await screen.findByText('Excel file downloaded.')).toBeVisible();
    const xlsx = urls.find((u) => u.searchParams.get('format') === 'xlsx')!;
    expect(Object.fromEntries(xlsx.searchParams)).toEqual({ format: 'xlsx' });
    // Never "AU" alone, and no literal "start_end" (raters, 22 Dec 2026).
    expect(saved).toEqual(['ahmedabad-university-sports-activity_all-dates.xlsx']);
  });

  it('shows the clicked button busy and turns both off until the file arrives', async () => {
    stubDownload();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(api('/admin/audit-logs'), async ({ request }) => {
        if (new URL(request.url).searchParams.get('format') !== 'xlsx') return undefined;
        await gate;
        return new HttpResponse('x', {
          headers: {
            'Content-Disposition':
              'attachment; filename="ahmedabad-university-sports-activity_all-dates.xlsx"',
          },
        });
      }),
    );
    const { user } = open();
    await changes();
    const excel = screen.getByRole('button', { name: 'Download Excel' });
    const spreadsheet = screen.getByRole('button', { name: 'Download spreadsheet' });
    await user.click(excel);
    await waitFor(() => expect(excel).toHaveAttribute('aria-busy', 'true'));
    // The one pressed is off but keeps focus (aria-disabled); the other is disabled (round 3).
    expect(excel).toHaveAttribute('aria-disabled', 'true');
    expect(excel).toHaveFocus();
    expect(spreadsheet).toBeDisabled();
    expect(spreadsheet).not.toHaveAttribute('aria-busy');
    release();
    expect(await screen.findByText('Excel file downloaded.')).toBeVisible();
    expect(excel).toBeEnabled();
    expect(spreadsheet).toBeEnabled();
    expect(excel).not.toHaveAttribute('aria-busy');
  });

  it('shows the server sentence when a download is too big, and a plain one when it fails', async () => {
    const { click } = stubDownload();
    server.use(
      http.get(api('/admin/audit-logs'), ({ request }) => {
        const format = new URL(request.url).searchParams.get('format');
        if (format === 'csv') {
          return HttpResponse.json(
            {
              error_code: 'VALIDATION_ERROR',
              message:
                'That is more than 100,000 changes. Choose a shorter date range or add a filter.',
            },
            { status: 422 },
          );
        }
        if (format === 'xlsx') {
          return HttpResponse.json(
            { error_code: 'SERVER_ERROR', message: 'psycopg OperationalError' },
            { status: 500 },
          );
        }
        return undefined;
      }),
    );
    const { user } = open();
    const list = await changes();
    await user.click(screen.getByRole('button', { name: 'Download spreadsheet' }));
    expect(await screen.findByText(/more than 100,000 changes/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Download Excel' }));
    expect(
      await screen.findByText('Something went wrong on our side. Please try again.'),
    ).toBeVisible();
    expect(screen.queryByText(/psycopg/)).not.toBeInTheDocument();
    expect(screen.queryByText('Spreadsheet downloaded.')).not.toBeInTheDocument();
    expect(click).not.toHaveBeenCalled();
    // The page stays as it was, and both buttons can be tried again.
    expect(list).toBeVisible();
    expect(screen.getByRole('button', { name: 'Download spreadsheet' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Download Excel' })).toBeEnabled();
  });

  it('turns the downloads off while the dates are reversed, and never sends them', async () => {
    const urls = auditRequests();
    const { user } = open();
    await changes();
    await user.type(screen.getByLabelText('From'), '2026-12-11');
    await user.type(screen.getByLabelText('To'), '2026-12-01');
    expect(await screen.findByText('The first date is after the last date.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Download spreadsheet' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download Excel' })).toBeDisabled();
    expect(urls.some((u) => u.searchParams.has('format'))).toBe(false);
  });

  it('a 401 during the download signs the user out, like every other request', async () => {
    const { user, router } = open();
    await changes();
    server.use(
      http.get(api('/admin/audit-logs'), ({ request }) =>
        new URL(request.url).searchParams.get('format') === 'csv'
          ? HttpResponse.json(
              { error_code: 'UNAUTHENTICATED', message: 'Your session has ended.' },
              { status: 401 },
            )
          : undefined,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Download spreadsheet' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });
});

function failedEmail(over: Partial<EmailOutboxItem> = {}): EmailOutboxItem {
  return {
    id: 'e-1',
    to_email: 'aarav@ahduni.edu.in',
    template: 'VERIFICATION_APPROVED',
    status: 'FAILED',
    attempts: 5,
    last_error_summary: 'The mail server refused the message.',
    created_at: mockNow().toISOString(),
    sent_at: null,
    next_attempt_at: mockNow().toISOString(),
    ...over,
  };
}

describe('Email problems', () => {
  it('stays hidden when nothing is wrong, but still lists each daily job', async () => {
    db.jobRuns = [
      {
        job_name: 'expire_verifications',
        last_run_date: '2026-12-11',
        status: 'SUCCEEDED',
        finished_at: '2026-12-11T00:05:00+05:30',
        stats: null,
      },
    ];
    open();
    expect(await screen.findByText(/ID expiry check ran today at 12:05 AM/)).toBeVisible();
    expect(screen.queryByText(/couldn't be sent/)).not.toBeInTheDocument();
  });

  it('writes older job runs with a capitalised day, flags a failed run, and names unknown jobs', async () => {
    db.jobRuns = [
      {
        job_name: 'send_expiry_reminders',
        last_run_date: '2026-12-09',
        status: 'SUCCEEDED',
        finished_at: '2026-12-09T00:06:00+05:30',
        stats: { queued: 4 },
      },
      {
        job_name: 'purge_old_outbox_rows',
        last_run_date: '2026-12-11',
        status: 'FAILED',
        finished_at: '2026-12-11T00:01:00+05:30',
        stats: null,
      },
      {
        job_name: 'sweep_orphan_id_cards',
        last_run_date: '2026-12-11',
        status: 'RUNNING',
        finished_at: null,
        stats: null,
      },
      {
        job_name: 'brand_new_job',
        last_run_date: '2026-12-10',
        status: 'SUCCEEDED',
        finished_at: '2026-12-10T00:02:00+05:30',
        stats: null,
      },
    ];
    open();
    const jobs = await screen.findByRole('list', { name: 'Daily jobs' });
    expect(
      within(jobs).getByText('ID expiry reminders ran on Wed 9 Dec at 12:06 AM'),
    ).toBeVisible();
    expect(within(jobs).getByText('Old email clean-up failed today at 12:01 AM')).toBeVisible();
    expect(
      within(jobs).getByText('ID photo clean-up started today and has not finished'),
    ).toBeVisible();
    expect(within(jobs).getByText('Brand new job ran yesterday at 12:02 AM')).toBeVisible();
  });

  it('warns about a FAILED email, lists it, and Try again clears the banner on refetch', async () => {
    db.emailOutbox = [failedEmail()];
    const { user } = open();
    expect(await screen.findByText("1 email couldn't be sent")).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'See emails' }));
    const list = await screen.findByRole('list', { name: "Emails that couldn't be sent" });
    expect(within(list).getByText('ID approved')).toBeVisible();
    expect(within(list).getAllByText(/aarav@ahduni.edu.in/).length).toBeGreaterThan(0);
    expect(within(list).getByText(/mail server refused/)).toBeVisible();
    await user.click(within(list).getByRole('button', { name: /Try again/ }));
    await waitFor(() =>
      expect(screen.queryByText("1 email couldn't be sent")).not.toBeInTheDocument(),
    );
    expect(db.emailOutbox[0].status).toBe('PENDING');
  });

  it('shows the retry in the Activity log right away (the API audits it as EMAIL_RETRIED)', async () => {
    db.emailOutbox = [failedEmail()];
    const { user } = open();
    await changes();
    await user.click(await screen.findByRole('button', { name: 'See emails' }));
    const emails = await screen.findByRole('list', { name: "Emails that couldn't be sent" });
    await user.click(within(emails).getByRole('button', { name: /Try again/ }));
    const list = await changes();
    expect(await within(list).findByText(/retried a failed email$/)).toBeVisible();
    expect(within(list).getByText('Email sent again')).toBeVisible();
    // One retry, one row: a second click on an email that is no longer FAILED writes nothing.
    expect(db.audit.filter((r) => r.action_type === 'EMAIL_RETRIED')).toHaveLength(1);
  });

  it('says how many failed emails are not in the list when there are more than one page', async () => {
    db.emailOutbox = Array.from({ length: 60 }, (_, i) => failedEmail({ id: `e-${i}` }));
    const { user } = open();
    expect(await screen.findByText("60 emails couldn't be sent")).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'See emails' }));
    expect(await screen.findByText('Showing the newest 50 of 60.')).toBeVisible();
  });

  it('warns when the queue is delayed', async () => {
    db.emailOutbox = [
      failedEmail({
        status: 'PENDING',
        next_attempt_at: new Date(mockNow().getTime() - 40 * 60_000).toISOString(),
      }),
    ];
    open();
    expect(
      await screen.findByText('Emails are delayed — the oldest has waited 40 minutes'),
    ).toBeVisible();
  });

  it('is shown to an Admin too: both staff roles open the Activity log', async () => {
    db.emailOutbox = [failedEmail()];
    renderApp('/admin/audit', { persona: 'admin' });
    expect(await screen.findByText(/couldn't be sent/)).toBeVisible();
  });
});

describe('Activity log: a privacy notice publication (21 Dec 2026)', () => {
  it('lists what the editor published, in words, with the text behind "Show details"', async () => {
    // Publish from the editor against the mock API, then read the log it wrote.
    const editor = renderApp('/admin/privacy', { persona: 'super_admin' });
    const box = await screen.findByRole('textbox', { name: /The notice/ }, { timeout: 5_000 });
    await editor.user.clear(box);
    await editor.user.type(box, 'Short notice.');
    await editor.user.click(
      within(screen.getByRole('main')).getByRole('button', { name: 'Publish new version' }),
    );
    await editor.user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish new version',
      }),
    );
    await screen.findByText(/^Published version /);
    editor.unmount();

    const { user } = open();
    const list = await changes();
    const first = items(list)[0];
    expect(first).toHaveTextContent(/Sonia Mehta published a new privacy notice \(version .+\)\./);
    expect(within(first).getByText('Privacy notice published')).toBeVisible();
    expect(within(first).getByText('Super admin')).toBeVisible();
    await user.click(within(first).getByRole('button', { name: /Show details/ }));
    expect(within(first).getByText(line('Body: Not set → Short notice.'))).toBeVisible();
    expect(first.textContent).not.toMatch(/PRIVACY_PUBLISHED|null|\{/);
  });
});

/* Raters 22 Dec 2026 (a11y A9/A10/A15, desktop D7/D16, tablet T09, android A13). */
describe('Activity log — rater fixes', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a sentence that starts with an Arabic name stays a left-to-right English sentence', async () => {
    db.audit = [
      row({
        actor_name: 'مريم العربية',
        summary: 'مريم العربية Rtl accepted the terms and conditions.',
      }),
    ];
    open();
    const sentence = await screen.findByText(/accepted the terms and conditions/);
    expect(sentence).toHaveAttribute('dir', 'ltr');
  });

  it('"Show details" is a 44 px touch target', async () => {
    db.audit = [row()];
    open();
    const list = await changes();
    expect(within(list).getByRole('button', { name: /Show details/ })).toHaveClass('min-h-11');
  });

  it('three quick clicks on a download send one request', async () => {
    const urls = auditRequests();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => 'blob:activity');
    URL.revokeObjectURL = vi.fn();
    open();
    await changes();
    const button = screen.getByRole('button', { name: 'Download spreadsheet' });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText('Spreadsheet downloaded.')).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(urls.filter((u) => u.searchParams.get('format') === 'csv')).toHaveLength(1);
  });

  it('a reversed range is said once under both dates and marks both invalid', async () => {
    open();
    await changes();
    const from = screen.getByLabelText('From');
    const to = screen.getByLabelText('To');
    fireEvent.change(from, { target: { value: '2026-12-11' } });
    fireEvent.change(to, { target: { value: '2026-12-01' } });
    const error = await screen.findByText('The first date is after the last date.');
    expect(from).toBeInvalid();
    expect(to).toBeInvalid();
    expect(to.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
