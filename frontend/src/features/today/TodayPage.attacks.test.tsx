import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { istDateTime } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { clearCsrfCookie, renderApp } from '@/test/app';

/* Today (AD02) error paths through the whole app, at 2:20 PM IST (Court 1's 3 PM booking is next). */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
});

/** Open Court 1's 3 PM booking and its cancel sheet, with a reason typed. */
async function openCancelSheet(reason = 'Court needs repair') {
  const app = renderApp('/admin/today', { persona: 'admin' });
  await app.user.click(
    await screen.findByRole('button', { name: /^Badminton Court 1, 3 PM: .+, booked by / }),
  );
  const panel = screen.getByRole('region', { name: 'Badminton · Court 1' });
  await app.user.click(within(panel).getByRole('button', { name: 'Cancel this booking…' }));
  const sheet = screen.getByRole('alertdialog', { name: /^Cancel .+'s booking\?$/ });
  fireEvent.change(within(sheet).getByLabelText(/Reason the student will see/), {
    target: { value: reason },
  });
  const submit = within(sheet).getByRole('button', { name: /^Cancel .+'s booking$/ });
  return { ...app, panel, sheet, submit };
}

const overrideError = (code: string, status = 400) =>
  http.post(api('/admin/bookings/:id/override'), () =>
    HttpResponse.json({ error_code: code, message: 'raw server text' }, { status }),
  );

describe('Today — refusals in plain words', () => {
  it('a race lost to the student (INVALID_OVERRIDE) tells staff to refresh', async () => {
    server.use(overrideError('INVALID_OVERRIDE'));
    const { user, sheet, submit } = await openCancelSheet();
    await user.click(submit);
    expect(
      await within(sheet).findByText(
        'This booking has already changed — the student or another staff member may have just acted. Refresh to see the latest.',
      ),
    ).toBeVisible();
    expect(screen.queryByText('raw server text')).not.toBeInTheDocument();
  });

  it('a missing CSRF cookie is refused by the server and explained, nothing changes', async () => {
    const { user, sheet, submit } = await openCancelSheet();
    clearCsrfCookie();
    await user.click(submit);
    expect(
      await within(sheet).findByText(
        'Your session needs a refresh. Reload the page and try again.',
      ),
    ).toBeVisible();
    expect(db.bookings.some((b) => b.cancellation_reason === 'Court needs repair')).toBe(false);
  });

  it('a double-click on the cancel button sends one CANCEL request with the CSRF header', async () => {
    const posts: Request[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && request.url.includes('/override')) {
        posts.push(request.clone());
      }
    });
    const { user, submit } = await openCancelSheet();
    await user.dblClick(submit);
    expect(await screen.findByText(/Booking cancelled\. .+ will get an email\./)).toBeVisible();
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].headers.get('X-CSRF-Token')).toBe('mock-csrf-token');
    await expect(posts[0].json()).resolves.toEqual({
      action: 'CANCEL',
      reason: 'Court needs repair',
    });
  });

  it('a reason with markup is sent and shown as plain text, never as HTML', async () => {
    const reason = '<img src=x onerror="alert(1)"> Court flooded';
    const { user, submit } = await openCancelSheet(reason);
    await user.click(submit);
    expect(await screen.findByText(/Booking cancelled\. .+ will get an email\./)).toBeVisible();
    expect(db.bookings.some((b) => b.cancellation_reason === reason)).toBe(true);
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('a booker name with markup is shown as text on the board and in the panel', async () => {
    const threePm = Date.parse(istDateTime(mockToday(), '15:00'));
    const start = db.bookings.find(
      (b) => b.venue_id === 1 && b.status === 'CONFIRMED' && Date.parse(b.start_time) === threePm,
    )!;
    const evil = { ...db.users.find((u) => u.id === start.user_id)! };
    evil.id = 'u-evil';
    evil.full_name = '<b>Bold</b> Hacker';
    db.users.push(evil);
    start.user_id = 'u-evil';
    const app = renderApp('/admin/today', { persona: 'super_admin' });
    const cell = await screen.findByRole('button', {
      name: 'Badminton Court 1, 3 PM: <b>Bold</b> H., booked by <b>Bold</b> Hacker',
    });
    expect(cell).toHaveTextContent('<b>Bold</b> H.');
    await app.user.click(cell);
    expect(
      within(screen.getByRole('region', { name: 'Badminton · Court 1' })).getByText(
        '<b>Bold</b> Hacker',
      ),
    ).toBeInTheDocument();
    expect([...document.querySelectorAll('b')].some((el) => el.textContent === 'Bold')).toBe(false);
  });
});

describe('Today — keyboard', () => {
  it('keyboard only: a board cell opens the booking panel with Enter, and cancelling works with Space', async () => {
    const app = renderApp('/admin/today', { persona: 'admin' });
    const cell = await screen.findByRole('button', {
      name: /^Badminton Court 1, 3 PM: .+, booked by /,
    });
    cell.focus();
    await app.user.keyboard('{Enter}');
    const panel = screen.getByRole('region', { name: 'Badminton · Court 1' });
    const cancel = within(panel).getByRole('button', { name: 'Cancel this booking…' });
    cancel.focus();
    await app.user.keyboard(' ');
    expect(screen.getByRole('alertdialog', { name: /^Cancel .+'s booking\?$/ })).toBeVisible();
  });
});

/* Raters 22 Dec 2026 (iphone-small, tablet): offline, a cancel used to wait silently and go
   through later, after staff had closed the sheet. */
describe('Today — offline cancel', () => {
  afterEach(() => {
    vi.spyOn(navigator, 'onLine', 'get').mockRestore();
  });

  it(`says "You're offline" in the sheet, and nothing is sent after the sheet is closed`, async () => {
    const posts: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && request.url.includes('/override')) posts.push(request.url);
    });
    const { user, sheet, submit } = await openCancelSheet('Rain on the court');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    server.use(http.post(api('/admin/bookings/:id/override'), () => HttpResponse.error()));

    await user.click(submit);
    expect(
      await within(sheet).findByText("You're offline. Connect to the internet and try again."),
    ).toBeVisible();
    const tried = posts.length;

    await user.click(within(sheet).getByRole('button', { name: 'Keep booking' }));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    server.resetHandlers();
    window.dispatchEvent(new Event('online'));
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(posts).toHaveLength(tried);
    expect(db.bookings.some((b) => b.cancellation_reason === 'Rain on the court')).toBe(false);
  });
});

/*
 * Raters, 22 Dec 2026: closing "Cancel this booking?" while the cancel was on its way dropped the
 * 409/500 message (the cancel or the refusal happened, but staff saw nothing).
 */
describe('Today — the cancel sheet cannot be closed while the cancel is on its way', () => {
  it('stays open on Keep booking and Escape (even in the same tick) and shows the failure', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(api('/admin/bookings/:id/override'), async () => {
        await gate;
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'boom', request_id: 'r1' },
          { status: 500 },
        );
      }),
    );
    const { user, sheet, submit } = await openCancelSheet();
    const keep = within(sheet).getByRole('button', { name: 'Keep booking' });

    try {
      act(() => {
        submit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        keep.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
      await user.keyboard('{Escape}');
      expect(sheet).toBeVisible();
    } finally {
      release();
    }
    expect(await within(sheet).findByRole('alert')).toBeVisible();
  });
});
