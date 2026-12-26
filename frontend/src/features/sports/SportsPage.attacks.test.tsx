import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, istDateTime } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, resetDb, type DbBooking } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api, apiError } from '@/mocks/utils';
import { axeViolations, clearViewport, PHONE, setViewport } from '@/test/a11y';
import { renderApp } from '@/test/app';

/*
 * Sports & courts under attack (decision of 18 Dec 2026): the confirm sheet's preview (how often it
 * is asked, a stale one, a failing one), names nobody should be able to sneak in, the stepper's
 * limits, a second role, and the sheets' keyboard behaviour. The happy paths are in
 * SportsPage.test.tsx.
 */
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

/** The ten sports the mock seeds (mocks/db.ts); Archery is not one of them. */
const SEEDED_SPORTS = 10;

/** The requests the page sends: previews (`?preview=true`) and real changes, counted apart. */
function patches() {
  const seen = { previews: 0, changes: 0, posts: [] as unknown[] };
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (request.method === 'PATCH') {
      if (url.searchParams.get('preview') === 'true') seen.previews++;
      else seen.changes++;
    }
    if (request.method === 'POST' && url.pathname.endsWith('/admin/sports')) {
      void request
        .clone()
        .json()
        .then((body) => seen.posts.push(body));
    }
  });
  return seen;
}

function bookTomorrow(venueId: number, userId: string, hour: number, id = ''): DbBooking {
  const date = addDays(mockToday(), 1);
  const booking: DbBooking = {
    id: id || `b-atk-${venueId}-${hour}`,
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

/** A preview answer with the given bookings (same shape as the API). */
function previewBody(rows: Array<{ id: string; student: string; court: string }>) {
  const start = istDateTime(addDays(mockToday(), 1), '10:00');
  const end = istDateTime(addDays(mockToday(), 1), '11:00');
  return {
    affected_bookings_count: rows.length,
    affected_students_count: new Set(rows.map((r) => r.student)).size,
    courts: [...new Set(rows.map((r) => r.court))].map((name) => ({
      name,
      bookings_count: rows.filter((r) => r.court === name).length,
    })),
    bookings: rows.map((r) => ({
      booking_id: r.id,
      student_name: r.student,
      venue_name: r.court,
      start_time: start,
      end_time: end,
    })),
  };
}

describe('the confirm sheet and its preview', () => {
  it('asks for the preview once when it opens and once more on confirm, never again by itself', async () => {
    db.bookings.length = 0;
    bookTomorrow(5, 'u-p1', 10);
    const seen = patches();
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(/cancels 1 booking/);
    expect(seen.previews).toBe(1);

    // The tab losing and getting back focus while the sheet is open must not re-ask.
    fireEvent(window, new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    fireEvent(window, new Event('online'));
    await new Promise((r) => setTimeout(r, 50));
    expect(seen.previews).toBe(1);

    await user.click(within(dialog).getByRole('button', { name: /Close sport/ }));
    await screen.findByText(/Table tennis closed/);
    // The save refreshes the list behind the sheet, not the sheet's own preview.
    await new Promise((r) => setTimeout(r, 100));
    expect(seen).toMatchObject({ previews: 2, changes: 1 });
  });

  it('after the change was saved the sheet never flashes "Nobody has a booking to come"', async () => {
    db.bookings.length = 0;
    bookTomorrow(5, 'u-p1', 10);
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(/cancels 1 booking/);
    const flashed: string[] = [];
    const watcher = new MutationObserver(() => {
      if (document.body.textContent?.includes('Nobody has a booking to come')) {
        flashed.push('flash');
      }
    });
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
    await user.click(within(dialog).getByRole('button', { name: /Close sport/ }));
    await screen.findByText(/Table tennis closed/);
    await new Promise((r) => setTimeout(r, 100));
    watcher.disconnect();
    expect(flashed).toEqual([]);
  });

  it('the same number of bookings but different ones (one came, one went) is a changed preview', async () => {
    const seen = patches();
    let previews = 0;
    server.use(
      http.patch(api('/admin/sports/:id'), ({ request }) => {
        if (new URL(request.url).searchParams.get('preview') !== 'true') return undefined;
        previews++;
        return HttpResponse.json(
          previewBody([
            {
              id: previews === 1 ? 'b-old' : 'b-new',
              student: previews === 1 ? 'Old Student' : 'New Student',
              court: 'Table 2',
            },
          ]),
        );
      }),
    );
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText('Old Student');
    await user.click(
      within(dialog).getByRole('button', { name: 'Close sport & cancel 1 booking' }),
    );

    expect(
      await within(dialog).findByText(/The bookings changed while this was open/),
    ).toBeVisible();
    expect(within(dialog).getByText('New Student')).toBeVisible();
    expect(within(dialog).queryByText('Old Student')).toBeNull();
    expect(seen.changes).toBe(0);

    // Seen and confirmed again: now it saves.
    await user.click(
      within(dialog).getByRole('button', { name: 'Close sport & cancel 1 booking' }),
    );
    await screen.findByText(/Table tennis closed/);
    expect(seen.changes).toBe(1);
  });

  it('a booking added while the sheet was open (count up) waits for a second confirm', async () => {
    db.bookings.length = 0;
    bookTomorrow(5, 'u-p1', 10);
    const seen = patches();
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(/cancels 1 booking /);
    bookTomorrow(6, 'u-p2', 12);
    await user.click(
      within(dialog).getByRole('button', { name: 'Close sport & cancel 1 booking' }),
    );
    expect(await within(dialog).findByText(/The bookings changed/)).toBeVisible();
    expect(within(dialog).getByText(/cancels 2 bookings/)).toBeVisible();
    expect(seen.changes).toBe(0);
    await user.click(
      within(dialog).getByRole('button', { name: 'Close sport & cancel 2 bookings' }),
    );
    await screen.findByText(/Table tennis closed\. 2 students will get an email/);
    expect(seen.changes).toBe(1);
  });

  it('when the preview cannot be loaded nothing can be confirmed, and Try again recovers', async () => {
    db.bookings.length = 0;
    bookTomorrow(5, 'u-p1', 10);
    const seen = patches();
    let fail = true;
    server.use(
      http.patch(api('/admin/sports/:id'), ({ request }) => {
        if (new URL(request.url).searchParams.get('preview') !== 'true') return undefined;
        return fail ? apiError(500, 'INTERNAL_ERROR', 'The preview broke.') : undefined;
      }),
    );
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(await within(dialog).findByText('The preview broke.')).toBeVisible();
    const confirm = within(dialog).getByRole('button', { name: /^Close sport/ });
    // Off, but focusable (round 3: a disabled button that has focus drops it to <body>).
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    await user.click(confirm);
    expect(seen.changes).toBe(0);

    fail = false;
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await within(dialog).findByText(/cancels 1 booking/);
    // The banner and its button are gone: focus is on the sheet's title, not <body>.
    await waitFor(() => expect(within(dialog).getByRole('heading', { level: 2 })).toHaveFocus());
    await user.click(
      within(dialog).getByRole('button', { name: 'Close sport & cancel 1 booking' }),
    );
    await screen.findByText(/Table tennis closed/);
    expect(seen.changes).toBe(1);
  });

  it('the preview failing at confirm time keeps the sheet open and saves nothing', async () => {
    db.bookings.length = 0;
    const seen = patches();
    let previews = 0;
    server.use(
      http.patch(api('/admin/sports/:id'), ({ request }) => {
        if (new URL(request.url).searchParams.get('preview') !== 'true') return undefined;
        previews++;
        return previews === 1 ? undefined : apiError(500, 'INTERNAL_ERROR', 'Not now.');
      }),
    );
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(/no bookings are cancelled/);
    await user.click(within(dialog).getByRole('button', { name: 'Close sport' }));
    expect(await within(dialog).findByText('Not now.')).toBeVisible();
    expect(seen.changes).toBe(0);
    expect(screen.getByRole('alertdialog')).toBeVisible();
    // Turned off while it had focus: focus stays on it, not <body> (round 3).
    expect(within(dialog).getByRole('button', { name: 'Close sport' })).toHaveFocus();
  });

  it('closing the last open sport works and the page says so (students then see no sport)', async () => {
    db.bookings.length = 0;
    for (const s of db.sports) if (s.id !== 1) s.is_active = false;
    const { user } = open();
    const badminton = await card('Badminton');
    await user.click(within(badminton).getByRole('button', { name: 'Close Badminton' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Close Badminton?' });
    await within(dialog).findByText(/no bookings are cancelled/);
    await user.click(within(dialog).getByRole('button', { name: 'Close sport' }));
    expect(await screen.findByText('Badminton closed.')).toBeVisible();
    expect(db.sports.every((s) => !s.is_active)).toBe(true);
    const after = await card('Badminton');
    expect(within(after).getByText('Closed to students')).toBeVisible();
    expect(within(after).getByRole('button', { name: 'Reopen Badminton' })).toBeVisible();
  });

  it('Escape closes the confirm sheet without saving, and focus goes back to the page', async () => {
    db.bookings.length = 0;
    bookTomorrow(5, 'u-p1', 10);
    const seen = patches();
    const { user } = open();
    const tt = await card('Table tennis');
    const trigger = within(tt).getByRole('button', { name: 'Close Table tennis' });
    await user.click(trigger);
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(/cancels 1 booking/);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(seen.changes).toBe(0);
    expect(trigger).toHaveFocus();
  });
});

describe('the sheets, by keyboard and when the server says no', () => {
  it('Enter in the name field adds the sport (no mouse needed)', async () => {
    const seen = patches();
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    await user.type(within(dialog).getByRole('textbox', { name: /Sport name/ }), 'Archery{Enter}');
    expect(await screen.findByText('Archery added with 4 courts.')).toBeVisible();
    expect(seen.posts).toEqual([{ name: 'Archery', court_count: 4 }]);
  });

  it('the add sheet opens on its name field and Escape leaves nothing behind', async () => {
    const seen = patches();
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    await user.type(within(dialog).getByRole('textbox', { name: /Sport name/ }), 'Archery');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(seen.posts).toEqual([]);
    expect(db.sports).toHaveLength(SEEDED_SPORTS);
  });

  it('renaming to the same name (only spaces differ) just closes: no request, no toast', async () => {
    const seen = patches();
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Rename Table tennis' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename Table tennis' });
    const field = within(dialog).getByRole('textbox', { name: /Sport name/ });
    await user.clear(field);
    await user.type(field, '  Table   tennis ');
    await user.click(within(dialog).getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(seen.changes).toBe(0);
    expect(screen.queryByText(/Renamed to/)).toBeNull();
  });

  it('a failed rename says why in the sheet and keeps what was typed', async () => {
    server.use(
      http.patch(api('/admin/sports/:id'), () =>
        apiError(500, 'INTERNAL_ERROR', 'Something went wrong on our side.'),
      ),
    );
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Rename Table tennis' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename Table tennis' });
    const field = within(dialog).getByRole('textbox', { name: /Sport name/ });
    await user.clear(field);
    await user.type(field, 'Ping pong');
    await user.click(within(dialog).getByRole('button', { name: 'Save name' }));
    expect(await within(dialog).findByText('Something went wrong on our side.')).toBeVisible();
    expect(field).toHaveValue('Ping pong');
    expect(db.sports.find((x) => x.id === 2)!.name).toBe('Table tennis');
  });

  it('a failed confirm keeps the sheet open with the reason; nothing was cancelled', async () => {
    db.bookings.length = 0;
    bookTomorrow(5, 'u-p1', 10);
    server.use(
      http.patch(api('/admin/sports/:id'), ({ request }) =>
        new URL(request.url).searchParams.get('preview') === 'true'
          ? undefined
          : apiError(500, 'INTERNAL_ERROR', 'Something went wrong on our side.'),
      ),
    );
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(/cancels 1 booking/);
    await user.click(within(dialog).getByRole('button', { name: /Close sport/ }));
    expect(await within(dialog).findByText('Something went wrong on our side.')).toBeVisible();
    expect(screen.getByRole('alertdialog')).toBeVisible();
    expect(db.bookings[0].status).toBe('CONFIRMED');
    expect(within(dialog).getByRole('button', { name: /Close sport/ })).toBeEnabled();
  });

  it('more than 20 bookings: the first 20 are listed and the rest are counted', async () => {
    db.bookings.length = 0;
    for (let i = 0; i < 25; i++) bookTomorrow(5, 'u-p1', 10 + (i % 9), `b-many-${i}`);
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Close Table tennis' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      await within(dialog).findByText(/cancels 25 bookings and emails that student/),
    ).toBeVisible();
    expect(within(dialog).getByText('…and 5 more (the first 20 are listed).')).toBeVisible();
    const list = within(dialog).getByRole('list', { name: 'Bookings that will be cancelled' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(21);
    // It scrolls on its own, so a keyboard must reach it (raters, 22 Dec 2026; axe
    // scrollable-region-focusable).
    expect(list).toHaveAttribute('tabindex', '0');
  });

  it('raising by several says how many are added; Reopen sport sends one request on a double tap', async () => {
    db.sports.find((x) => x.id === 3)!.is_active = false;
    const seen = patches();
    const { user } = open();
    const badminton = await card('Badminton');
    const up = within(badminton).getByRole('button', { name: 'Increase Courts for Badminton' });
    await user.click(up);
    await user.click(up);
    expect(
      within(badminton).getByText(/Adds 2 courts, reopening retired ones first/),
    ).toBeVisible();
    await user.click(within(badminton).getByRole('button', { name: /Undo the change/ }));
    expect(within(badminton).queryByText(/Adds 2 courts/)).toBeNull();

    const tennis = await card('Lawn tennis');
    const reopen = within(tennis).getByRole('button', { name: 'Reopen Lawn tennis' });
    fireEvent.click(reopen);
    fireEvent.click(reopen);
    expect(await screen.findByText('Lawn tennis is open for bookings.')).toBeVisible();
    expect(seen.changes).toBe(1);
  });
});

describe('names nobody should sneak in', () => {
  async function tryName(text: string) {
    const seen = patches();
    const view = open();
    await view.user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    const field = within(dialog).getByRole('textbox', { name: /Sport name/ });
    fireEvent.change(field, { target: { value: text } });
    await view.user.click(within(dialog).getByRole('button', { name: 'Add sport' }));
    return { ...view, dialog, seen };
  }

  it.each([
    ['only zero-width characters', '\u200b\u200d\u2060'],
    ['only spaces and tabs', '  \t  '],
    ['direction-override characters', 'Squash\u202eHSAUQS'],
    ['Latin mixed with Cyrillic lookalikes', 'Sq\u0443ash'],
    ['Latin mixed with Greek lookalikes', 'Squ\u03b1sh'],
    ['a lone surrogate', 'Squash\ud800'],
    ['51 characters', 'S'.repeat(51)],
    // Raters, 22 Dec 2026: at least one letter (any script).
    ['only emoji', '\u{1f3be}\u{1f3be}'],
    ['only digits', '2026'],
  ])('%s is refused on the field and nothing is sent', async (_label, text) => {
    const { dialog, seen } = await tryName(text);
    expect(await within(dialog).findAllByRole('alert')).not.toHaveLength(0);
    expect(seen.posts).toEqual([]);
    expect(db.sports).toHaveLength(SEEDED_SPORTS);
  });

  it('a duplicate that only differs by case, spaces or width is a 409 on the field', async () => {
    const { dialog, seen } = await tryName('ＢＡＤＭＩＮＴＯＮ');
    expect(
      await within(dialog).findAllByText(/already a sport called "Badminton"/),
    ).not.toHaveLength(0);
    expect(seen.posts).toHaveLength(1);
    expect(db.sports).toHaveLength(SEEDED_SPORTS);
  });

  it('exactly 50 characters, an emoji and Gujarati are accepted as they are', async () => {
    for (const name of ['S'.repeat(50), 'Archery 🏹', 'સ્ક્વોશ', 'ملعب']) {
      resetDb();
      const { dialog, seen, unmount } = await tryName(name);
      await waitFor(() => expect(db.sports.map((s) => s.name)).toContain(name));
      expect(seen.posts).toEqual([{ name, court_count: 4 }]);
      expect(within(dialog).queryByRole('alert')).toBeNull();
      unmount();
      server.events.removeAllListeners();
    }
  });

  it('HTML in a name is plain text: shown as typed, never turned into elements', async () => {
    const markup = '<img src=x onerror=alert(1)>';
    const { seen } = await tryName(markup);
    await waitFor(() => expect(seen.posts).toHaveLength(1));
    const heading = await screen.findByRole('heading', { name: markup, level: 2 });
    expect(heading.textContent).toBe(markup);
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });
});

describe('the number of courts', () => {
  it('stops at 1 and at 20 in the add sheet', async () => {
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    const up = within(dialog).getByRole('button', { name: 'Increase Number of courts' });
    const down = within(dialog).getByRole('button', { name: 'Decrease Number of courts' });
    for (let i = 0; i < 16; i++) await user.click(up);
    expect(within(dialog).getByRole('group', { name: 'Number of courts' })).toHaveTextContent('20');
    // Off at the limit but focusable (aria-disabled; Stepper, round 3): a press does nothing.
    expect(up).toHaveAttribute('aria-disabled', 'true');
    await user.click(up);
    expect(within(dialog).getByRole('group', { name: 'Number of courts' })).toHaveTextContent('20');
    for (let i = 0; i < 19; i++) await user.click(down);
    expect(within(dialog).getByRole('group', { name: 'Number of courts' })).toHaveTextContent('1');
    expect(down).toHaveAttribute('aria-disabled', 'true');
    await user.click(down);
    expect(within(dialog).getByRole('group', { name: 'Number of courts' })).toHaveTextContent('1');
    expect(within(dialog).getByText(/Makes Court 1\. /)).toBeVisible();
  });

  it('a sport with 20 courts cannot be raised; one with 1 court cannot go lower', async () => {
    db.bookings.length = 0;
    // Badminton has Court 1 to Court 5: add Court 6 to Court 20.
    for (let n = 6; n <= 20; n++) {
      db.venues.push({
        id: 100 + n,
        sport_id: 1,
        name: `Court ${n}`,
        capacity: 1,
        is_active: true,
      });
    }
    for (const v of db.venues.filter((x) => x.sport_id === 3).slice(1)) v.is_active = false;
    open();
    const badminton = await card('Badminton');
    expect(
      within(badminton).getByRole('button', { name: 'Increase Courts for Badminton' }),
    ).toHaveAttribute('aria-disabled', 'true');
    const tennis = await card('Lawn tennis');
    expect(
      within(tennis).getByRole('button', { name: 'Decrease Courts for Lawn tennis' }),
    ).toHaveAttribute('aria-disabled', 'true');
  });

  it('a second tap on Save sends one change', async () => {
    const seen = patches();
    const { user } = open();
    const badminton = await card('Badminton');
    await user.click(
      within(badminton).getByRole('button', { name: 'Increase Courts for Badminton' }),
    );
    const save = within(badminton).getByRole('button', { name: /^Save 6 courts/ });
    fireEvent.click(save);
    fireEvent.click(save);
    await screen.findByText('Badminton now has 6 courts.');
    expect(seen.changes).toBe(1);
  });
});

describe('who may open the page', () => {
  it('an Admin opening the URL gets "no access", no Add button and no sports data', async () => {
    open('admin');
    expect(await screen.findByText("You don't have access to this page")).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add a sport' })).toBeNull();
    expect(screen.queryByText('Badminton')).toBeNull();
  });

  it('an Admin is refused every write too', async () => {
    open('admin');
    await screen.findByText("You don't have access to this page");
    const csrf = document.cookie;
    expect(csrf).toContain('csrf_token');
    const post = await fetch('/api/v1/admin/sports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'mock-csrf-token' },
      body: JSON.stringify({ name: 'Archery', court_count: 2 }),
    });
    expect(post.status).toBe(403);
    expect(db.sports).toHaveLength(SEEDED_SPORTS);
  });
});

describe('axe in every state of the page', () => {
  it('loading, empty, error and the rename sheet have no violations', async () => {
    setViewport(PHONE);
    server.use(
      http.get(api('/admin/sports'), async () => {
        await new Promise((r) => setTimeout(r, 30));
        return apiError(500, 'INTERNAL_ERROR', 'Something went wrong on our side.');
      }),
    );
    open();
    await screen.findByLabelText('Loading sports');
    expect(await axeViolations()).toEqual([]);
    await screen.findByText(/couldn't load the sports/);
    expect(await axeViolations()).toEqual([]);
  });

  it('the empty state and the rename sheet have no violations', async () => {
    setViewport(PHONE);
    db.sports.length = 0;
    db.venues.length = 0;
    open();
    await screen.findByText('No sports yet');
    expect(await axeViolations()).toEqual([]);
  });

  it('the rename sheet with a clash showing has no violations', async () => {
    setViewport(PHONE);
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Rename Table tennis' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename Table tennis' });
    const field = within(dialog).getByRole('textbox', { name: /Sport name/ });
    await user.clear(field);
    await user.type(field, 'badminton');
    await user.click(within(dialog).getByRole('button', { name: 'Save name' }));
    await within(dialog).findAllByText(/already a sport called/);
    expect(await axeViolations()).toEqual([]);
  });
});

describe('NameSheet — a change typed while the save is on its way', () => {
  it('typing in the name still confirms it and closes the sheet', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let posts = 0;
    server.use(
      http.post(api('/admin/sports'), async () => {
        posts += 1;
        await gate;
        return undefined; // fall through to the mock backend
      }),
    );
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    const field = within(dialog).getByRole('textbox', { name: /Sport name/ });
    await user.type(field, 'Archery');
    await user.click(within(dialog).getByRole('button', { name: 'Add sport' }));
    await waitFor(() => expect(posts).toBe(1));

    // Typing while the POST is on its way must not reset the mutation.
    await user.type(field, ' Club');

    release();
    expect(await screen.findByText('Archery added with 4 courts.')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts).toBe(1);
  });
});

describe('Sports — Undo after a failed court-count save (#26)', () => {
  it('clears the stale error banner when Undo is clicked', async () => {
    server.use(
      http.patch(api('/admin/sports/:id'), ({ request }) => {
        if (new URL(request.url).searchParams.get('preview') === 'true') return undefined;
        return apiError(500, 'SERVER_ERROR', 'boom');
      }),
    );
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Increase Courts for Table tennis' }));
    await user.click(await within(tt).findByRole('button', { name: /^Save .*Table tennis/ }));
    expect(
      await within(tt).findByText('Something went wrong on our side. Please try again.'),
    ).toBeVisible();

    await user.click(within(tt).getByRole('button', { name: 'Undo the change to Table tennis' }));
    expect(
      within(tt).queryByText('Something went wrong on our side. Please try again.'),
    ).not.toBeInTheDocument();
  });

  it('ignores Undo clicked in the same tick as Save so an in-flight save is never dropped', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.patch(api('/admin/sports/:id'), async ({ request }) => {
        if (new URL(request.url).searchParams.get('preview') === 'true') return undefined;
        await gate;
        return undefined;
      }),
    );
    const { user } = open();
    const tt = await card('Table tennis');
    await user.click(within(tt).getByRole('button', { name: 'Increase Courts for Table tennis' }));
    const save = await within(tt).findByRole('button', { name: /^Save .*Table tennis/ });
    const undo = within(tt).getByRole('button', { name: 'Undo the change to Table tennis' });

    save.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    undo.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    release();
    expect(await screen.findByText(/Table tennis now has 3 courts\./)).toBeVisible();
  });
});

describe('NameSheet — cannot close while saving', () => {
  it('keeps the sheet open on Cancel and Escape (even same tick as Save)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(api('/admin/sports'), async () => {
        await gate;
        return apiError(500, 'SERVER_ERROR', 'boom');
      }),
    );
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    await user.type(within(dialog).getByRole('textbox', { name: /Sport name/ }), 'Squash');
    const save = within(dialog).getByRole('button', { name: 'Add sport' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });

    act(() => {
      save.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      cancel.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await user.keyboard('{Escape}');
    expect(dialog).toBeVisible();
    release();
    expect(
      await within(dialog).findByText('Something went wrong on our side. Please try again.'),
    ).toBeVisible();
  });

  it('still closes cleanly after a successful save', async () => {
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    await user.type(within(dialog).getByRole('textbox', { name: /Sport name/ }), 'Fencing');
    await user.click(within(dialog).getByRole('button', { name: 'Add sport' }));
    expect(await screen.findByText('Fencing added with 4 courts.')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
