import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, istDateTime } from '@/lib/time';
import { mockNow, mockToday } from '@/mocks/clock';
import { db, newId, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import VenuesPage from './VenuesPage';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

function renderPage() {
  const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
  return renderWithProviders(<VenuesPage />, { session: makeSession(me) });
}

/** Future CONFIRMED bookings on a court — what retiring it auto-cancels. */
function upcomingOn(venueId: number) {
  const now = mockNow().getTime();
  return db.bookings.filter(
    (b) => b.venue_id === venueId && b.status === 'CONFIRMED' && Date.parse(b.end_time) > now,
  );
}

/** One future booking for `userId` on `venueId`, `days` from today at `hhmm`. */
function addBooking(venueId: number, userId: string, days = 2, hhmm = '10:00') {
  const date = addDays(mockToday(), days);
  const end = `${String(Number(hhmm.slice(0, 2)) + 1).padStart(2, '0')}${hhmm.slice(2)}`;
  db.bookings.push({
    id: newId('b'),
    user_id: userId,
    venue_id: venueId,
    sport_id: db.venues.find((v) => v.id === venueId)!.sport_id,
    booking_date: date,
    start_time: istDateTime(date, hhmm),
    end_time: istDateTime(date, end),
    status: 'CONFIRMED',
    cancellation_reason: null,
    spot_no: 1,
    created_at: istDateTime(mockToday(), '09:00'),
    no_show_at: null,
    no_show_by_name: null,
  });
}

function sentBodies(spy: { mock: { calls: unknown[][] } }, path: string, method: string) {
  return (spy.mock.calls as Array<[unknown, RequestInit | undefined]>)
    .filter(
      ([url, init]) => typeof url === 'string' && url.includes(path) && init?.method === method,
    )
    .map(([url, init]) => ({
      url: url as string,
      body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as unknown,
    }));
}

describe('VenuesPage — Permanently retire court (H23)', () => {
  it('retires a court behind a warning popup listing the bookings it cancels', async () => {
    const user = userEvent.setup();
    db.bookings = db.bookings.filter((b) => b.venue_id !== 6);
    addBooking(6, 'u-student-approved', 2, '10:00');
    addBooking(6, 'u-student-approved', 3, '11:00');
    addBooking(6, 'u-p1', 2, '12:00');
    renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Permanently retire court Table tennis Table 2' }),
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Permanently retire Table tennis Table 2?',
    });
    // The preview saved nothing.
    expect(db.venues.find((v) => v.id === 6)?.is_active).toBe(true);
    expect(
      await within(dialog).findByText(
        'Retiring Table tennis Table 2 cancels 3 bookings (including any game still on) and emails those 2 students.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/can't be undone/)).toBeInTheDocument();
    const list = within(dialog).getByRole('list', { name: 'Bookings that will be cancelled' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(list).getAllByText('Ananya Iyer')).toHaveLength(2);

    await user.click(within(dialog).getByRole('button', { name: 'Permanently retire court' }));
    expect(
      await screen.findByText('Court retired. 2 students will get an email.'),
    ).toBeInTheDocument();
    expect(db.venues.find((v) => v.id === 6)).toMatchObject({ is_active: false });
    expect(upcomingOn(6)).toHaveLength(0);
    const reasons = new Set(
      db.bookings
        .filter((b) => b.venue_id === 6 && b.status === 'CANCELLED_BY_ADMIN')
        .map((b) => b.cancellation_reason),
    );
    expect(reasons).toEqual(new Set(['The sports office has closed Table 2 for bookings.']));
  });

  it('says nobody is booked, and the safe button keeps the court', async () => {
    const user = userEvent.setup();
    db.bookings = db.bookings.filter((b) => b.venue_id !== 6);
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Permanently retire court Table tennis Table 2' }),
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Permanently retire Table tennis Table 2?',
    });
    expect(
      await within(dialog).findByText(
        'No one has booked Table tennis Table 2 from now on, so no bookings are cancelled.',
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: 'Permanently retire court' }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('list')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Keep the court' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(db.venues.find((v) => v.id === 6)?.is_active).toBe(true);
  });

  it('shows a retired court as Retired, with no way to reopen it', async () => {
    renderPage();
    const badminton = await screen.findByRole('region', { name: /^Badminton/ });
    const retired = within(badminton).getByRole('listitem', { name: 'Badminton Court 5' });
    expect(within(retired).getByText('Retired')).toBeInTheDocument();
    expect(within(retired).queryByRole('switch')).not.toBeInTheDocument();
    expect(
      within(retired).queryByRole('button', { name: /retire|reopen|open/i }),
    ).not.toBeInTheDocument();
    // No court anywhere has an Open / Closed switch any more; only sports do.
    for (const court of screen.getAllByRole('listitem')) {
      expect(within(court).queryByRole('switch')).not.toBeInTheDocument();
    }
    // The count names open courts and how many are retired.
    expect(within(badminton).getByText('4 courts · 1 retired')).toBeInTheDocument();
  });

  it('has no closed-reason or staff note anywhere (F23)', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Edit Badminton Court 5' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Badminton Court 5' });
    expect(within(dialog).queryByLabelText(/note|reason/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Net repair')).not.toBeInTheDocument();
  });

  it('asks again when bookings change between the preview and the confirm', async () => {
    const user = userEvent.setup();
    db.bookings = db.bookings.filter((b) => b.venue_id !== 6);
    addBooking(6, 'u-student-approved');
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Permanently retire court Table tennis Table 2' }),
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Permanently retire Table tennis Table 2?',
    });
    await within(dialog).findByText(/cancels 1 booking /);
    const confirm = within(dialog).getByRole('button', { name: 'Permanently retire court' });
    // Someone books the court while the popup is open.
    addBooking(6, 'u-p1', 3);
    await user.click(confirm);
    expect(
      await within(dialog).findByText(
        'The bookings on this court changed while this was open. Check the new numbers, then confirm again.',
      ),
    ).toBeInTheDocument();
    expect(db.venues.find((v) => v.id === 6)?.is_active).toBe(true);
    expect(await within(dialog).findByText(/cancels 2 bookings /)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Permanently retire court' }));
    expect(
      await screen.findByText('Court retired. 2 students will get an email.'),
    ).toBeInTheDocument();
    expect(upcomingOn(6)).toHaveLength(0);
  });

  it('does not claim to cancel anything when someone else retired the court meanwhile', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    db.bookings = db.bookings.filter((b) => b.venue_id !== 6);
    addBooking(6, 'u-student-approved');
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Permanently retire court Table tennis Table 2' }),
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Permanently retire Table tennis Table 2?',
    });
    await within(dialog).findByText(/cancels 1 booking /);
    const confirm = within(dialog).getByRole('button', { name: 'Permanently retire court' });
    // Another Super admin retires it first (its booking is cancelled by that change).
    db.venues.find((v) => v.id === 6)!.is_active = false;
    for (const b of upcomingOn(6)) b.status = 'CANCELLED_BY_ADMIN';
    await user.click(confirm);
    expect(
      await within(dialog).findByText('This court has already been retired.'),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: 'Permanently retire court' }),
    ).not.toBeInTheDocument();
    const saves = sentBodies(fetchSpy, '/admin/venues/6', 'PATCH').filter(
      (c) => !c.url.includes('preview'),
    );
    expect(saves).toHaveLength(0);
    fetchSpy.mockRestore();
  });

  it('keeps the court and says so when the Super admin lost the role mid-session (403)', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Permanently retire court Table tennis Table 2' }),
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Permanently retire Table tennis Table 2?',
    });
    const confirm = await within(dialog).findByRole('button', { name: 'Permanently retire court' });
    db.users.find((u) => u.id === 'u-sonia')!.role = 'reception_admin';
    await user.click(confirm);
    expect(
      await within(dialog).findByText(
        "You don't have access to this. Ask a Super admin if something needs fixing.",
      ),
    ).toBeInTheDocument();
    expect(db.venues.find((v) => v.id === 6)?.is_active).toBe(true);
  });

  it('labels the popup for screen readers and keeps the safe button reachable by keyboard', async () => {
    const user = userEvent.setup();
    renderPage();
    const retire = await screen.findByRole('button', {
      name: 'Permanently retire court Table tennis Table 2',
    });
    retire.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Permanently retire Table tennis Table 2?',
    });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    await within(dialog).findByRole('button', { name: 'Permanently retire court' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(db.venues.find((v) => v.id === 6)?.is_active).toBe(true);
  });
});

describe('VenuesPage — closing a sport warns with the preview (H23)', () => {
  it('lists the bookings closing a sport cancels, then closes it', async () => {
    const user = userEvent.setup();
    db.bookings = db.bookings.filter((b) => b.sport_id !== 2);
    addBooking(5, 'u-student-approved');
    addBooking(6, 'u-p1');
    renderPage();
    await user.click(await screen.findByRole('switch', { name: 'Table tennis open for bookings' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Close Table tennis?' });
    expect(
      await within(dialog).findByText(
        'Closing Table tennis cancels 2 bookings on its courts (including any game still on) and emails those 2 students.',
      ),
    ).toBeInTheDocument();
    const list = within(dialog).getByRole('list', { name: 'Bookings that will be cancelled' });
    expect(within(list).getByText('Ananya Iyer')).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole('button', { name: 'Close sport & cancel 2 bookings' }),
    );
    expect(
      await screen.findByText('Sport closed. 2 students will get an email.'),
    ).toBeInTheDocument();
    expect(db.sports.find((s) => s.id === 2)?.is_active).toBe(false);
    const reasons = new Set(
      db.bookings
        .filter((b) => b.sport_id === 2 && b.status === 'CANCELLED_BY_ADMIN')
        .map((b) => b.cancellation_reason),
    );
    expect(reasons).toEqual(new Set(['The sports office has closed Table tennis for bookings.']));
    // A closed sport can be opened again (its courts were never retired).
    await user.click(screen.getByRole('switch', { name: 'Table tennis open for bookings' }));
    expect(await screen.findByText('Table tennis is open for bookings.')).toBeInTheDocument();
    expect(db.sports.find((s) => s.id === 2)?.is_active).toBe(true);
  });
});

describe('VenuesPage — Add new sport / Add new court (R2, G30)', () => {
  it('offers "Add new sport" and "Add new court"', async () => {
    renderPage();
    expect(await screen.findByRole('button', { name: 'Add new sport' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add new court' })).toBeInTheDocument();
  });

  it('refuses a new court under a closed sport with the plain SPORT_INACTIVE copy', async () => {
    const user = userEvent.setup();
    db.sports.find((s) => s.id === 3)!.is_active = false;
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Add new court' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add new court' });
    await user.selectOptions(within(dialog).getByLabelText('Sport'), 'Tennis (closed)');
    await user.type(within(dialog).getByRole('textbox', { name: 'Court name' }), 'Court 2');
    await user.click(within(dialog).getByRole('button', { name: 'Add court' }));
    expect(
      await within(dialog).findByText(
        'This sport is closed. Open the sport first, then add or reopen its courts.',
      ),
    ).toBeInTheDocument();
    expect(db.venues.some((v) => v.sport_id === 3 && v.name === 'Court 2')).toBe(false);
  });

  it('hides the capacity control: whole courts say so, sample shared courts show their spots', async () => {
    renderPage();
    const tennis = await screen.findByRole('region', { name: /^Tennis/ });
    expect(screen.queryByRole('radio', { name: 'Shared spots' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Whole court' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Players per time slot/ })).not.toBeInTheDocument();
    expect(within(tennis).getByText('Whole court · 1 booking takes the court')).toBeInTheDocument();
    const badminton = screen.getByRole('region', { name: /^Badminton/ });
    expect(
      within(badminton).getAllByText('Shared spots · 4 players per time slot').length,
    ).toBeGreaterThan(0);
  });

  it('adds a court without sending a capacity, so it is a whole court', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Add new court' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add new court' });
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Increase/ })).not.toBeInTheDocument();
    expect(
      within(dialog).getByText('Whole court: one booking takes the whole court.'),
    ).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText('Sport'), 'Tennis');
    await user.type(within(dialog).getByRole('textbox', { name: 'Court name' }), 'Court 2');
    await user.click(within(dialog).getByRole('button', { name: 'Add court' }));

    expect(await screen.findByText(/Tennis Court 2 added/)).toBeInTheDocument();
    expect(sentBodies(fetchSpy, '/admin/venues', 'POST').map((c) => c.body)).toEqual([
      { sport_id: 3, name: 'Court 2', is_active: true },
    ]);
    expect(db.venues.find((v) => v.sport_id === 3 && v.name === 'Court 2')).toMatchObject({
      capacity: 1,
      is_active: true,
    });
    fetchSpy.mockRestore();
  });

  it('sends one POST when Add court is pressed twice quickly (double submit)', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    server.use(
      http.post(api('/admin/venues'), async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return HttpResponse.json(
          {
            id: 99,
            sport_id: 3,
            name: 'Court 2',
            capacity: 1,
            is_active: true,
            upcoming_bookings_count: 0,
          },
          { status: 201 },
        );
      }),
    );
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Add new court to Tennis' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add new court' });
    const field = within(dialog).getByRole('textbox', { name: 'Court name' });
    await user.type(field, 'Court 2');
    await user.keyboard('{Enter}{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Add court' }));
    expect(await screen.findByText(/Tennis Court 2 added/)).toBeInTheDocument();
    expect(sentBodies(fetchSpy, '/admin/venues', 'POST')).toHaveLength(1);
    fetchSpy.mockRestore();
  });

  it('shows the API sentence under the name when it only differs in case or invisible characters', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Add new court to Badminton' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add new court' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Court name' }), 'court\u200b 3');
    await user.click(within(dialog).getByRole('button', { name: 'Add court' }));
    expect(
      await within(dialog).findByText(
        'There is already a court called "Court 3" in this sport. Pick a different name.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'Court name' })).toHaveValue(
      'court\u200b 3',
    );
    expect(db.venues.filter((v) => v.sport_id === 1)).toHaveLength(5);
  });

  it('checks names like the API: plain text, counted in characters, so long emoji names fit', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Add new court to Tennis' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add new court' });
    const field = within(dialog).getByRole('textbox', { name: 'Court name' });
    // A direction override would show the name backwards: refused before anything is sent.
    fireEvent.change(field, { target: { value: 'Court \u202e2' } });
    await user.click(within(dialog).getByRole('button', { name: 'Add court' }));
    expect(await within(dialog).findByText('Write the name as plain text.')).toBeInTheDocument();
    expect(sentBodies(fetchSpy, '/admin/venues', 'POST')).toHaveLength(0);
    // 61 characters is one too many.
    fireEvent.change(field, { target: { value: 'x'.repeat(61) } });
    await user.click(within(dialog).getByRole('button', { name: 'Add court' }));
    expect(
      await within(dialog).findByText('Keep the court name to 60 characters or fewer.'),
    ).toBeInTheDocument();
    // 31 emoji are 31 characters (62 UTF-16 units): accepted, and shown in full.
    fireEvent.change(field, { target: { value: '🎾'.repeat(31) } });
    await user.click(within(dialog).getByRole('button', { name: 'Add court' }));
    expect(
      await screen.findByText(`Tennis ${'🎾'.repeat(31)} added. Students can book it now.`),
    ).toBeInTheDocument();
    expect(db.venues.some((v) => v.name === '🎾'.repeat(31))).toBe(true);
    fetchSpy.mockRestore();
  });

  it('edits a court without any capacity control and sends no capacity', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Edit Badminton Court 2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Badminton Court 2' });
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: /Increase|Decrease/ }),
    ).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/Players per time slot/)).not.toBeInTheDocument();
    const field = within(dialog).getByRole('textbox', { name: 'Court name' });
    await user.clear(field);
    await user.type(field, 'Hall Court');
    await user.click(within(dialog).getByRole('button', { name: 'Save court' }));

    expect(await screen.findByText(/Badminton Hall Court saved/)).toBeInTheDocument();
    expect(sentBodies(fetchSpy, '/admin/venues/2', 'PATCH').map((c) => c.body)).toEqual([
      { name: 'Hall Court' },
    ]);
    expect(db.venues.find((v) => v.id === 2)).toMatchObject({ name: 'Hall Court', capacity: 4 });
    fetchSpy.mockRestore();
  });

  it('starts a fresh database with no courts; the first sport and court are a whole court', async () => {
    const user = userEvent.setup();
    db.sports = [];
    db.venues = [];
    db.bookings = [];
    db.blocks = [];
    renderPage();
    expect(await screen.findByText('No sports yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add new court' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add new sport' }));
    const sportDialog = await screen.findByRole('dialog', { name: 'Add new sport' });
    await user.type(within(sportDialog).getByRole('textbox', { name: 'Sport name' }), 'Squash');
    await user.click(within(sportDialog).getByRole('button', { name: 'Add sport' }));
    await user.click(await screen.findByRole('button', { name: 'Add new court to Squash' }));
    const courtDialog = await screen.findByRole('dialog', { name: 'Add new court' });
    expect(within(courtDialog).queryByRole('radio')).not.toBeInTheDocument();
    await user.type(within(courtDialog).getByRole('textbox', { name: 'Court name' }), 'Court A');
    await user.click(within(courtDialog).getByRole('button', { name: 'Add court' }));

    const squash = await screen.findByRole('region', { name: /^Squash/ });
    expect(
      await within(squash).findByText('Whole court · 1 booking takes the court'),
    ).toBeInTheDocument();
    expect(within(squash).queryByText(/Shared spots/)).not.toBeInTheDocument();
    expect(db.venues).toEqual([expect.objectContaining({ name: 'Court A', capacity: 1 })]);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Increase|Decrease/ })).not.toBeInTheDocument();
  });

  it('shows a shared court of any size read-only, never as a whole court', async () => {
    db.venues.find((v) => v.id === 5)!.capacity = 20;
    renderPage();
    const tableTennis = await screen.findByRole('region', { name: /^Table tennis/ });
    expect(
      within(tableTennis).getByText('Shared spots · 20 players per time slot'),
    ).toBeInTheDocument();
    expect(
      within(tableTennis).getByText('Shared spots · 2 players per time slot'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Increase|Decrease/ })).not.toBeInTheDocument();
  });
});
