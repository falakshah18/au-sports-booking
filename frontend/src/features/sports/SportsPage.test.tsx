import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mockToday } from '@/mocks/clock';
import { db, resetDb, type DbBooking } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { addDays, istDateTime } from '@/lib/time';
import { axeViolations, clearViewport, PHONE, setViewport } from '@/test/a11y';
import { renderApp } from '@/test/app';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  clearViewport();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

const open = (persona: 'super_admin' | 'admin' = 'super_admin') =>
  renderApp('/admin/sports', { persona });

/**
 * The mock seeds the University's ten sports (mocks/db.ts): Badminton 5 courts, Squash 2 open and
 * a retired Court 3, Table tennis 2 tables, Lawn tennis 2 courts, … A new sport in these tests is
 * one the list doesn't have (Archery).
 */
const SEEDED_SPORTS = 10;

/** Watch the writes the page sends (method + path + body). */
function writes() {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'GET') return;
    void request
      .clone()
      .json()
      .then((body) =>
        sent.push({
          method: request.method,
          path: new URL(request.url).pathname + new URL(request.url).search,
          body,
        }),
      );
  });
  return sent;
}

function bookTomorrow(venueId: number, userId: string, hour: number): DbBooking {
  const date = addDays(mockToday(), 1);
  const booking: DbBooking = {
    id: `b-ui-${venueId}-${hour}`,
    user_id: userId,
    venue_id: venueId,
    sport_id: db.venues.find((v) => v.id === venueId)!.sport_id,
    booking_date: date,
    start_time: istDateTime(date, `${hour}:00`),
    end_time: istDateTime(date, `${hour + 1}:00`),
    status: 'CONFIRMED',
    cancellation_reason: null,
    spot_no: 1,
    created_at: new Date().toISOString(),
  };
  db.bookings.push(booking);
  return booking;
}

const card = async (name: string) =>
  (await screen.findByRole('heading', { name, level: 2 })).closest('li') as HTMLElement;

describe('Sports & courts page', () => {
  it('lists every sport with its open courts, open or closed', async () => {
    db.sports.find((s) => s.id === 3)!.is_active = false;
    open();
    const badminton = await card('Badminton');
    expect(within(badminton).getByText('Open')).toBeVisible();
    expect(
      within(badminton).getByRole('group', { name: 'Courts for Badminton' }),
    ).toHaveTextContent('5');
    // A retired court is not counted: Squash has 2 open courts and a retired Court 3.
    expect(
      within(await card('Squash')).getByRole('group', { name: 'Courts for Squash' }),
    ).toHaveTextContent('2');
    const tennis = await card('Lawn tennis');
    expect(within(tennis).getByText('Closed to students')).toBeVisible();
    expect(within(tennis).getByRole('button', { name: 'Reopen Lawn tennis' })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(SEEDED_SPORTS);
  });

  it('is for Super admins only: an Admin gets no page and no API', async () => {
    open('admin');
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Sports & courts' })).toBeNull(),
    );
    expect(screen.queryByRole('button', { name: 'Add a sport' })).toBeNull();
    const response = await fetch('/api/v1/admin/sports');
    expect(response.status).toBe(403);
  });

  it('shows an empty state with Add a sport when there are none', async () => {
    db.sports.length = 0;
    db.venues.length = 0;
    open();
    expect(await screen.findByText('No sports yet')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add a sport' })).toBeVisible();
  });

  it('shows a retryable error when loading fails', async () => {
    let fail = true;
    server.use(
      http.get(api('/admin/sports'), () =>
        fail
          ? HttpResponse.json(
              { error_code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.' },
              { status: 500 },
            )
          : HttpResponse.json([]),
      ),
    );
    const { user } = open();
    expect(await screen.findByText(/couldn't load the sports/)).toBeVisible();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No sports yet')).toBeVisible();
  });

  it('adds a sport with its courts in one request', async () => {
    const sent = writes();
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    await user.type(within(dialog).getByRole('textbox', { name: /Sport name/ }), '  Archery ');
    await user.click(within(dialog).getByRole('button', { name: 'Increase Number of courts' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add sport' }));
    expect(await screen.findByText('Archery added with 5 courts.')).toBeVisible();
    await waitFor(() =>
      expect(sent).toEqual([
        { method: 'POST', path: '/api/v1/admin/sports', body: { name: 'Archery', court_count: 5 } },
      ]),
    );
    expect(await card('Archery')).toBeVisible();
  });

  it('checks the name before sending: blank, too long, mixed alphabets', async () => {
    const sent = writes();
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    const name = within(dialog).getByRole('textbox', { name: /Sport name/ });
    await user.click(within(dialog).getByRole('button', { name: 'Add sport' }));
    expect(
      await within(dialog).findAllByText(/Give the sport a name|Enter the sport name|sport/i),
    ).not.toHaveLength(0);
    expect(within(dialog).getByRole('alert', { name: '' })).toBeTruthy();
    await user.clear(name);
    await user.type(name, 'x'.repeat(51));
    await user.click(within(dialog).getByRole('button', { name: 'Add sport' }));
    expect(await within(dialog).findAllByText(/50 characters/)).not.toHaveLength(0);
    await user.clear(name);
    await user.type(name, 'Sp\u043ert');
    await user.click(within(dialog).getByRole('button', { name: 'Add sport' }));
    expect(await within(dialog).findAllByText(/one writing system/)).not.toHaveLength(0);
    expect(sent).toEqual([]);
    expect(db.sports).toHaveLength(SEEDED_SPORTS);
  });

  it('shows the 409 for a name already used, on the field', async () => {
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    await user.type(within(dialog).getByRole('textbox', { name: /Sport name/ }), 'badminton');
    await user.click(within(dialog).getByRole('button', { name: 'Add sport' }));
    expect(
      await within(dialog).findAllByText(/already a sport called "Badminton"/),
    ).not.toHaveLength(0);
    expect(db.sports).toHaveLength(SEEDED_SPORTS);
  });

  it('a double tap on Add sport sends one request', async () => {
    const sent = writes();
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    await user.type(within(dialog).getByRole('textbox', { name: /Sport name/ }), 'Archery');
    await user.dblClick(within(dialog).getByRole('button', { name: 'Add sport' }));
    await screen.findByText(/Archery added/);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(db.sports.filter((s) => s.name === 'Archery')).toHaveLength(1);
  });

  it('adding courts saves straight away and reopens retired ones', async () => {
    const { user } = open();
    // Squash: Court 1 and Court 2 open, Court 3 (venue 21) retired.
    const squash = await card('Squash');
    await user.click(within(squash).getByRole('button', { name: 'Increase Courts for Squash' }));
    expect(within(squash).getByText(/reopening retired ones first/)).toBeVisible();
    await user.click(within(squash).getByRole('button', { name: 'Save 3 courts for Squash' }));
    expect(await screen.findByText('Squash now has 3 courts.')).toBeVisible();
    expect(db.venues.find((v) => v.id === 21)!.is_active).toBe(true);
    expect(db.venues.filter((v) => v.sport_id === 4)).toHaveLength(3);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('Undo drops the draft without a request', async () => {
    const sent = writes();
    const { user } = open();
    const badminton = await card('Badminton');
    await user.click(
      within(badminton).getByRole('button', { name: 'Decrease Courts for Badminton' }),
    );
    await user.click(
      within(badminton).getByRole('button', { name: 'Undo the change to Badminton' }),
    );
    expect(within(badminton).queryByRole('button', { name: /^Save/ })).toBeNull();
    expect(sent).toEqual([]);
  });

  it('retiring courts asks first, with the numbers, and cancels only on confirm', async () => {
    db.bookings.length = 0;
    // Badminton Court 5 (venue 8) and Court 4 (venue 4) are the highest numbers: retired first.
    bookTomorrow(8, 'u-student-approved', 10);
    bookTomorrow(4, 'u-p1', 11);
    // A booking on a court that stays open is not touched.
    const kept = bookTomorrow(3, 'u-p1', 12);
    const sent = writes();
    const { user } = open();
    const badminton = await card('Badminton');
    const stepper = within(badminton).getByRole('button', {
      name: 'Decrease Courts for Badminton',
    });
    await user.click(stepper);
    await user.click(stepper);
    await user.click(
      within(badminton).getByRole('button', { name: 'Save 3 courts for Badminton' }),
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Retire 2 courts of Badminton?',
    });
    expect(
      await within(dialog).findByText(/Retiring Court 4 and Court 5 cancels 2 bookings/),
    ).toBeVisible();
    expect(within(dialog).getByText('Ananya Iyer')).toBeVisible();
    expect(sent.filter((s) => s.method === 'PATCH' && !s.path.includes('preview'))).toEqual([]);

    await user.click(within(dialog).getByRole('button', { name: 'Retire & cancel 2 bookings' }));
    expect(
      await screen.findByText(/Badminton now has 3 courts\. 2 students will get an email/),
    ).toBeVisible();
    expect(db.bookings.filter((b) => b.status === 'CANCELLED_BY_ADMIN')).toHaveLength(2);
    expect(kept.status).toBe('CONFIRMED');
    expect(db.venues.filter((v) => v.sport_id === 1 && v.is_active)).toHaveLength(3);
  });

  it('"Keep the courts" saves nothing', async () => {
    db.bookings.length = 0;
    bookTomorrow(8, 'u-p1', 10);
    const { user } = open();
    const badminton = await card('Badminton');
    await user.click(
      within(badminton).getByRole('button', { name: 'Decrease Courts for Badminton' }),
    );
    await user.click(
      within(badminton).getByRole('button', { name: 'Save 4 courts for Badminton' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Keep the courts' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(db.venues.filter((v) => v.sport_id === 1 && v.is_active)).toHaveLength(5);
    expect(db.bookings.every((b) => b.status !== 'CANCELLED_BY_ADMIN')).toBe(true);
  });

  it('with nobody booked the sheet says so and the button has no cancel count', async () => {
    db.bookings.length = 0;
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Decrease Courts for Table tennis' }));
    await user.click(within(tt).getByRole('button', { name: 'Save 1 court for Table tennis' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Retire 1 court of Table tennis?',
    });
    expect(await within(dialog).findByText(/no bookings are cancelled/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Retire court' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(db.venues.find((v) => v.id === 6)!.is_active).toBe(false);
  });

  it('closing a sport warns, cancels on confirm and offers Reopen after', async () => {
    db.bookings.length = 0;
    bookTomorrow(5, 'u-p1', 10);
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Close Table tennis?' });
    expect(await within(dialog).findByText(/cancels 1 booking /)).toBeVisible();
    await user.click(
      within(dialog).getByRole('button', { name: 'Close sport & cancel 1 booking' }),
    );
    expect(
      await screen.findByText(/Table tennis closed\. 1 student will get an email/),
    ).toBeVisible();
    expect(db.bookings[0].cancellation_reason).toBe(
      'The sports office has closed Table tennis for bookings.',
    );
    const after = await card('Table tennis');
    await user.click(within(after).getByRole('button', { name: 'Reopen Table tennis' }));
    expect(await screen.findByText('Table tennis is open for bookings.')).toBeVisible();
  });

  it('a double tap on the confirm button sends one change', async () => {
    db.bookings.length = 0;
    bookTomorrow(5, 'u-p1', 10);
    const sent = writes();
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(/cancels 1 booking/);
    await user.dblClick(within(dialog).getByRole('button', { name: /Close sport/ }));
    await screen.findByText(/Table tennis closed/);
    await waitFor(() =>
      expect(sent.filter((s) => s.method === 'PATCH' && !s.path.includes('preview'))).toHaveLength(
        1,
      ),
    );
  });

  it('renames, and shows a clash with another sport on the field', async () => {
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Rename Table tennis' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename Table tennis' });
    const name = within(dialog).getByRole('textbox', { name: /Sport name/ });
    await user.clear(name);
    await user.type(name, 'LAWN  TENNIS');
    await user.click(within(dialog).getByRole('button', { name: 'Save name' }));
    expect(
      await within(dialog).findAllByText(/already a sport called "Lawn tennis"/),
    ).not.toHaveLength(0);
    await user.clear(name);
    await user.type(name, 'Table  Tennis  Club');
    await user.click(within(dialog).getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Renamed to Table Tennis Club.')).toBeVisible();
    expect(db.sports.find((s) => s.id === 2)!.name).toBe('Table Tennis Club');
  });

  it('handles a very long name without breaking the card', async () => {
    db.sports.find((s) => s.id === 3)!.name = 'W'.repeat(50);
    open();
    const long = await card('W'.repeat(50));
    expect(long).toBeVisible();
  });

  it('shows the server message when a change fails', async () => {
    server.use(
      http.patch(api('/admin/sports/:id'), () =>
        HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.' },
          { status: 500 },
        ),
      ),
    );
    const { user } = open();
    const badminton = await card('Badminton');
    await user.click(
      within(badminton).getByRole('button', { name: 'Increase Courts for Badminton' }),
    );
    await user.click(within(badminton).getByRole('button', { name: /^Save 6 courts/ }));
    expect(await within(badminton).findByText(/Something went wrong/)).toBeVisible();
  });

  it('has no axe violations: page, add sheet with an error, and confirm sheet (phone)', async () => {
    setViewport(PHONE);
    db.bookings.length = 0;
    bookTomorrow(5, 'u-p1', 10);
    const { user } = open();
    await card('Badminton');
    expect(await axeViolations()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Add a sport' }));
    const add = await screen.findByRole('dialog', { name: 'Add a sport' });
    await user.click(within(add).getByRole('button', { name: 'Add sport' }));
    await within(add).findAllByRole('alert');
    expect(await axeViolations()).toEqual([]);
    await user.click(within(add).getByRole('button', { name: 'Cancel' }));
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(/cancels 1 booking/);
    expect(await axeViolations()).toEqual([]);
  });
});
