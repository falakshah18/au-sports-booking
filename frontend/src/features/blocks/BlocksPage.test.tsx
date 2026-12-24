import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { delay, http, HttpResponse } from 'msw';
import { istDateTime } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, newId, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { buildStaffHomeSummary } from '@/mocks/rules';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import BlocksPage from './BlocksPage';

// Multi-step flows against the mock backend; give them room when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 20_000 });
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
  return renderWithProviders(<BlocksPage />, { session: makeSession(me) });
}

describe('BlocksPage — New block (desktop panel)', () => {
  it('focuses the panel on open, closes with Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    expect(within(panel).getByRole('heading', { name: 'New block' })).toHaveFocus();

    await user.click(within(panel).getByRole('button', { name: 'Close new block' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'New block' })).not.toBeInTheDocument(),
    );

    const trigger = screen.getByRole('button', { name: 'New block' });
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    expect(await screen.findByRole('heading', { name: 'New block' })).toHaveFocus();

    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'New block' })).not.toBeInTheDocument(),
    );
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    const reopened = await screen.findByRole('region', { name: 'New block' });
    await user.click(within(reopened).getByRole('button', { name: 'Cancel' }));
    expect(trigger).toHaveFocus();
  });

  it('names the outcome on the button from the clash check', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });

    // The time starts on the next whole hour today, 3–4 PM (mock clock 2:20 PM; 16 Dec decision).
    expect(within(panel).getByLabelText<HTMLInputElement>('Starts').value).toBe('15:00');
    expect(within(panel).getByLabelText<HTMLInputElement>('Ends').value).toBe('16:00');
    expect(within(panel).getByLabelText<HTMLInputElement>(/^First day/).value).toBe(mockToday());
    // 4–5 PM today: Lawn tennis Court 1 is empty then.
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '16:00' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '17:00' } });
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    expect(
      await within(panel).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Block court' })).toBeInTheDocument();

    // Badminton Courts 3 and 4 are each booked (whole court, one student) at 4 PM.
    await user.click(within(panel).getByRole('button', { name: 'Lawn tennis Court 1' }));
    await user.click(within(panel).getByRole('button', { name: 'Badminton Court 3' }));
    await user.click(within(panel).getByRole('button', { name: 'Badminton Court 4' }));
    const button = await within(panel).findByRole(
      'button',
      { name: 'Block & cancel 2 bookings' },
      { timeout: 3000 },
    );
    expect(within(panel).getByText('2 students have booked these times')).toBeInTheDocument();

    // Saving needs the reason students will see.
    await user.click(button);
    expect(within(panel).getByText('Write the reason students will see.')).toBeInTheDocument();
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Team training',
    );
    await user.click(within(panel).getByRole('button', { name: 'Block & cancel 2 bookings' }));
    expect(
      await screen.findByText('Courts blocked. 2 students will get an email.'),
    ).toBeInTheDocument();
  });

  it("waits for the server's time before choosing the hour (not this device's clock)", async () => {
    // The device says 2:20 PM; the server, answering late, says 7:59 PM: 8–9 PM today.
    const sonia = db.users.find((u) => u.role === 'super_admin')!;
    server.use(
      http.get(api('/admin/home'), async () => {
        await delay(300);
        const summary = buildStaffHomeSummary(sonia);
        return HttpResponse.json({ ...summary, server_time: istDateTime(mockToday(), '19:59') });
      }),
    );
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    expect(within(panel).getByLabelText<HTMLInputElement>('Starts').value).toBe('20:00');
    expect(within(panel).getByLabelText<HTMLInputElement>('Ends').value).toBe('21:00');
  });

  it("falls back to this device's clock when Home can't tell the server's time", async () => {
    server.use(http.get(api('/admin/home'), () => new HttpResponse(null, { status: 500 })));
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' }, { timeout: 5000 });
    // The device's 2:20 PM: 3–4 PM today.
    expect(within(panel).getByLabelText<HTMLInputElement>('Starts').value).toBe('15:00');
  });

  it('shows an overlapping block from the clash check, on the button too, and saving is off', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    // Badminton Courts 1–2 have the repeating "Practice" block 6–7 PM today.
    await user.click(await within(panel).findByRole('button', { name: 'Badminton Court 1' }));
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '18:30' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '19:30' } });
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    // The preview (can_create false + block_conflicts) explains it before saving…
    expect(
      await within(panel).findByText(
        'This overlaps another block on the same court. Change the time or edit that block.',
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/“Practice”$/)).toBeInTheDocument();
    // …and the button names the reason instead of "Block court". Saving is off until the time is
    // changed (pages.md), as on Edit block: a tap sends nothing (round 3b; it was sent and
    // refused).
    const button = within(panel).getByRole('button', { name: 'Overlaps the “Practice” block' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    const blocksBefore = db.blocks.length;
    await user.click(button);
    expect(
      await within(panel).findByText(/This overlaps another block on the same court/),
    ).toBeInTheDocument();
    expect(within(panel).queryByText("The block wasn't saved")).not.toBeInTheDocument();
    expect(db.blocks).toHaveLength(blocksBefore);
  });

  it('refuses a block that has already ended: one message, and nothing is sent', async () => {
    const user = userEvent.setup();
    const creates = recordBodies('POST', '/admin/blocks', true);
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    // 6–7 AM today → preview 400 INVALID_BLOCK_RANGE.
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '06:00' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '07:00' } });
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    expect(
      await within(panel).findByText('That block has already ended today.', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Early drills',
    );
    const button = within(panel).getByRole('button', { name: 'Block court' });
    // Off (aria-disabled, so it keeps focus if it had it; round 3).
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await user.click(button);
    expect(within(panel).queryByText("The block wasn't saved")).not.toBeInTheDocument();
    expect(creates).toHaveLength(0);
  });

  it('after a 409 overlap from another save, lists that block and checks the clash again', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    // Today 3–4 PM (the default at 2:20 PM) on Lawn tennis Court 1: nothing booked or blocked yet.
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    expect(
      await within(panel).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    // Another Super admin blocks the same court and time after the clash check (seen against
    // the real API: the save is refused with 409 SLOT_UNAVAILABLE).
    const today = mockToday();
    db.blocks.push({
      id: newId('blk'),
      venue_id: 7,
      recurrence_group_id: null,
      recurrence: null,
      block_date: today,
      start_time: istDateTime(today, '15:00'),
      end_time: istDateTime(today, '16:00'),
      reason: 'Race winner',
      created_by_name: 'Arjun Rao',
      created_at: istDateTime(today, '14:19'),
    });
    await user.click(within(panel).getByRole('button', { name: 'Block court' }));
    expect(await within(panel).findByText("The block wasn't saved")).toBeInTheDocument();
    // "…or edit that block": the block is now on the list, and the form keeps its values while
    // the clash check names it instead of "No one has booked these times".
    expect(
      await screen.findByRole('button', { name: /^Edit block: .*Race winner$/ }, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(
      await within(panel).findByRole(
        'button',
        { name: 'Overlaps the “Race winner” block' },
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    expect(within(panel).getByRole('textbox', { name: 'Reason students will see' })).toHaveValue(
      'Coaching',
    );
  });
});

describe('BlocksPage — Coming up / Past 30 days', () => {
  it('lists a block that ended earlier today under Past 30 days, not nowhere', async () => {
    // 1:00 – 2:00 PM today with the mock clock at 2:20 PM: already over, but still today.
    db.blocks.push({
      id: newId('blk'),
      venue_id: 1,
      recurrence_group_id: null,
      recurrence: null,
      block_date: mockToday(),
      start_time: istDateTime(mockToday(), '13:00'),
      end_time: istDateTime(mockToday(), '14:00'),
      reason: 'test2',
      created_by_name: 'Tithi Modi',
      created_at: istDateTime(mockToday(), '09:00'),
    });
    const user = userEvent.setup();
    renderPage();
    // Coming up holds only what has not ended.
    expect(await screen.findByText('Inter-college tournament')).toBeInTheDocument();
    expect(screen.queryByText('test2')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show past blocks (last 30 days)' }));
    const pastSection = await screen.findByRole('region', { name: 'Past 30 days' });
    expect(within(pastSection).getByText('test2')).toBeInTheDocument();
    // Newest first: today's ended block heads the list, above the past week's Practice blocks.
    expect(within(pastSection).getAllByRole('listitem')[0]).toHaveTextContent('test2');
  });
});

describe('BlocksPage — Edit block', () => {
  it('previews the edit with confirm=false, shows overlaps, then saves with confirm=true', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH')
        void request
          .clone()
          .json()
          .then((b) => bodies.push(b));
    });
    renderPage();
    // "Inter-college practice" on Badminton Court 2, 4–6 PM in two days (a Practice day 6–7 PM).
    await user.click(
      await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
    );
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    const row = db.blocks.find((b) => b.reason === 'Inter-college practice')!;
    const originalEnd = row.end_time;

    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '18:30' } });
    expect(
      await within(panel).findByRole(
        'button',
        { name: 'Overlaps the “Practice” block' },
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
    // The preview saved nothing.
    expect(row.end_time).toBe(originalEnd);

    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '17:30' } });
    const save = await within(panel).findByRole(
      'button',
      { name: 'Save changes' },
      { timeout: 3000 },
    );
    await user.click(save);
    expect(await screen.findByText('Block changed.')).toBeInTheDocument();
    expect(row.end_time).toMatch(/T17:30/);
    expect(bodies).toContainEqual(expect.objectContaining({ confirm: false }));
    expect(bodies).toContainEqual(expect.objectContaining({ end_time: '17:30', confirm: true }));
    server.events.removeAllListeners();
  });

  it('keeps Save disabled when the clash check fails, as for a new block', async () => {
    const user = userEvent.setup();
    const bodies: { confirm?: boolean }[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH')
        void request
          .clone()
          .json()
          .then((b: { confirm?: boolean }) => bodies.push(b));
    });
    // The server refuses these times (a block whose hour has already ended today, say).
    server.use(
      http.patch(api('/admin/blocks/:id'), () =>
        apiError(400, 'VALIDATION_ERROR', 'The end time has already passed today.'),
      ),
    );
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
    );
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '18:30' } });

    // The failed check is on screen, and Save is shut: it cannot add a second error under it.
    await waitFor(
      () => expect(screen.getByRole('alert')).toHaveTextContent('already passed today'),
      { timeout: 5000 },
    );
    await waitFor(() =>
      expect(within(panel).getByRole('button', { name: 'Save changes' })).toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    await user.click(within(panel).getByRole('button', { name: 'Save changes' }));
    expect(bodies.filter((b) => b.confirm === true)).toEqual([]);
    server.events.removeAllListeners();
  });
});

describe('BlocksPage — Admin (#147)', () => {
  it("uses the Super admin's series limit from /me and never asks for Booking rules", async () => {
    setPersonaId('admin');
    db.settings.max_block_series_days = 30;
    const paths: string[] = [];
    server.events.on('request:start', ({ request }) => paths.push(new URL(request.url).pathname));
    const base = makeMe({ id: 'u-ravi', role: 'admin', full_name: 'Ravi Kumar' });
    const me = { ...base, settings: { ...base.settings, max_block_series_days: 30 } };
    renderWithProviders(<BlocksPage />, { session: makeSession(me) });
    const user = userEvent.setup();
    const panel = await screen.findByRole('region', { name: 'New block' });

    await user.click(within(panel).getByRole('switch', { name: 'Repeat every week on' }));
    expect(within(panel).getByText(/max 30 days/)).toBeInTheDocument();
    const until = within(panel).getByLabelText(/^Until/);
    const firstDay = within(panel).getByLabelText<HTMLInputElement>(/^First day/).value;
    const tooFar = new Date(`${firstDay}T00:00:00Z`);
    tooFar.setUTCDate(tooFar.getUTCDate() + 40);
    fireEvent.change(until, { target: { value: tooFar.toISOString().slice(0, 10) } });
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    expect(
      await within(panel).findByText('Up to 30 days ahead. Pick an earlier day.'),
    ).toBeInTheDocument();
    expect(paths).not.toContain('/api/v1/admin/settings');
    server.events.removeAllListeners();
  });
});

/** Request bodies sent with `method` to an API path starting with `path` (or exactly it). */
function recordBodies(method: string, path: string, exact = false) {
  const bodies: unknown[] = [];
  server.events.on('request:start', ({ request }) => {
    const pathname = new URL(request.url).pathname.replace(/^\/api\/v1/, '');
    if (request.method === method && (exact ? pathname === path : pathname.startsWith(path))) {
      void request
        .clone()
        .json()
        .then((b) => bodies.push(b));
    }
  });
  return bodies;
}

describe('BlocksPage — the contract of the real API (#232, #235)', () => {
  afterEach(() => server.events.removeAllListeners());

  it('runs the clash check before the reason is written (the preview needs a reason too)', async () => {
    const user = userEvent.setup();
    const previews = recordBodies('POST', '/admin/blocks/preview');
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    expect(
      await within(panel).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
    expect(previews.length).toBeGreaterThan(0);
    for (const body of previews) expect((body as { reason: string }).reason.trim()).not.toBe('');
  });

  it('counts the reason like the API: 120 characters at most, emoji once', async () => {
    const user = userEvent.setup();
    const creates = recordBodies('POST', '/admin/blocks', true);
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    const reason = within(panel).getByRole('textbox', { name: 'Reason students will see' });
    fireEvent.change(reason, { target: { value: 'a'.repeat(121) } });
    expect(within(panel).getByText('121 of 120 characters')).toBeInTheDocument();
    await user.click(
      await within(panel).findByRole('button', { name: 'Block court' }, { timeout: 3000 }),
    );
    expect(
      within(panel).getByText('Keep the reason to 120 characters or fewer.'),
    ).toBeInTheDocument();
    expect(creates).toHaveLength(0);
    // 120 emoji are 240 UTF-16 units but 120 characters: accepted and saved.
    fireEvent.change(reason, { target: { value: '🎾'.repeat(120) } });
    expect(within(panel).getByText('120 of 120 characters')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Block court' }));
    expect(await screen.findByText(/^Court blocked\./)).toBeInTheDocument();
    expect(db.blocks.some((b) => b.reason === '🎾'.repeat(120))).toBe(true);
  });

  it('names the students the save really emailed, even if someone booked after the check', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    await within(panel).findByText('No one has booked these times', {}, { timeout: 3000 });
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    // Ananya books Lawn tennis Court 1 at 3 PM (the default hour) after the clash check said nobody had.
    const today = mockToday();
    db.bookings.push({
      id: newId('b'),
      user_id: 'u-student-approved',
      venue_id: 7,
      sport_id: 3,
      booking_date: today,
      start_time: istDateTime(today, '15:00'),
      end_time: istDateTime(today, '16:00'),
      status: 'CONFIRMED',
      cancellation_reason: null,
      spot_no: 1,
      created_at: istDateTime(today, '14:00'),
    });
    await user.click(within(panel).getByRole('button', { name: 'Block court' }));
    expect(
      await screen.findByText('Court blocked. 1 student will get an email.'),
    ).toBeInTheDocument();
  });

  it('sends only the changed reason when renaming a series, so moved days keep their times', async () => {
    const user = userEvent.setup();
    const patches = recordBodies('PATCH', '/admin/blocks/');
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
    );
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    const reason = within(panel).getByRole('textbox', { name: 'Reason students will see' });
    await user.clear(reason);
    await user.type(reason, 'Varsity practice');
    await user.click(
      await within(panel).findByRole('button', { name: 'Save changes' }, { timeout: 3000 }),
    );
    expect(await screen.findByText('Block changed.')).toBeInTheDocument();
    expect(patches).toContainEqual({ reason: 'Varsity practice', confirm: true });
    for (const body of patches) {
      expect(body).not.toHaveProperty('start_time');
      expect(body).not.toHaveProperty('end_time');
    }
  });
});

/* Raters 22 Dec 2026 (desktop D12): at 1024-1150 "Coming up" was squeezed to 128 px. */
describe('BlocksPage — the list keeps a readable width beside the panel', () => {
  it('"Coming up" never gets narrower than 18rem while the panel is open', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'New block' });
    const list = screen.getByRole('heading', { name: 'Coming up' }).closest('section')!;
    expect(list.parentElement!.className).toMatch(
      /lg:grid-cols-\[minmax\(18rem,1fr\)_minmax\(0,34rem\)\]/,
    );
  });
});
