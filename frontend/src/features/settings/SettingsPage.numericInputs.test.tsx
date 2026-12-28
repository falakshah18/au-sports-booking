import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DRAFT_PREFIX } from '@/lib/useSessionDraft';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';

/*
 * #387 (slot length is 15-minute steps with the buttons, but any API-valid number can be typed),
 * #388 (0 days ahead is allowed), #389 (the last drop-downs are number boxes with the API's
 * bounds, inline errors and Save held back), and #390 (the repeating-block length has left this
 * page; an old kept draft must not leave an invisible edit behind).
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  sessionStorage.clear();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

async function typeNumber(
  user: ReturnType<typeof userEvent.setup>,
  box: HTMLElement,
  text: string,
) {
  await user.clear(box);
  if (text) await user.type(box, text);
}

const saveBar = () => screen.queryByRole('region', { name: 'Unsaved changes' });
const saveButton = () => screen.getByRole('button', { name: 'Save changes' });

const numericFields = [
  ['Each booking lasts', 'slot_duration_mins', '90', 90],
  ['How far ahead students can book', 'advance_booking_days', '5', 5],
  ['Bookings per student per day', 'default_daily_quota', '3', 3],
  ['Different courts per student per day', 'max_courts_per_day', '2', 2],
  ['Late booking: minutes that must be left', 'walk_in_cutoff_mins', '30', 30],
  ['Self-cancelling ends this long before the start', 'self_cancel_cutoff_mins', '60', 60],
  ['Approved access renews every', 'verification_validity_months', '12', 12],
  ['Reminder before access ends', 'expiry_reminder_days', '14', 14],
  ['Block times step', 'block_granularity_mins', '30', 30],
] as const;

const invalidFields = [
  ['Each booking lasts', '17', 'A booking must last 15 to 240 minutes, in steps of 5.'],
  ['How far ahead students can book', '31', 'Students can book 0 to 30 days ahead.'],
  ['Bookings per student per day', '0', 'Each student can book 1 to 20 times a day.'],
  [
    'Different courts per student per day',
    '21',
    'The courts-per-day limit must be 1 to 20, or no limit.',
  ],
  [
    'Late booking: minutes that must be left',
    '121',
    'The late booking cutoff must be 0 to 120 minutes.',
  ],
  [
    'Self-cancelling ends this long before the start',
    '1441',
    'The cancel cutoff must be 0 to 1440 minutes before the start.',
  ],
  ['Approved access renews every', '61', 'Approved access must last 1 to 60 months.'],
  [
    'Reminder before access ends',
    '181',
    'The renewal reminder can go 1 to 180 days before access ends.',
  ],
  ['Block times step', '7', 'Block times can step by 5, 10, 15, 20, 30 or 60 minutes.'],
] as const;

describe('Booking rules — every numeric setting is a number box (#389)', () => {
  it('shows all the numeric settings as number boxes, not drop-downs', async () => {
    renderApp('/admin/settings', { persona: 'super_admin' });
    for (const [label] of numericFields) {
      const box = await screen.findByRole('spinbutton', { name: label });
      expect(box).toHaveAttribute('type', 'number');
      expect(screen.queryByRole('combobox', { name: label })).not.toBeInTheDocument();
    }
  });

  it.each(numericFields)('saves %s as a number', async (label, key, text, expected) => {
    const user = userEvent.setup();
    renderApp('/admin/settings', { persona: 'super_admin' });
    await typeNumber(user, await screen.findByRole('spinbutton', { name: label }), text);
    await user.click(saveButton());

    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings[key]).toBe(expected);
  });

  it.each(invalidFields)(
    'shows the API message and keeps Save off for %s = %s',
    async (label, text, message) => {
      const user = userEvent.setup();
      let patches = 0;
      server.events.on('request:start', ({ request }) => {
        if (request.method === 'PATCH') patches += 1;
      });
      renderApp('/admin/settings', { persona: 'super_admin' });
      await typeNumber(user, await screen.findByRole('spinbutton', { name: label }), text);

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(saveButton()).toHaveAttribute('aria-disabled', 'true');
      expect(saveBar()).toBeInTheDocument();
      await user.click(saveButton());
      await waitFor(() => expect(patches).toBe(0));
    },
  );

  it('clears the error as soon as a valid number is typed back', async () => {
    const user = userEvent.setup();
    renderApp('/admin/settings', { persona: 'super_admin' });
    const box = await screen.findByRole('spinbutton', { name: 'Bookings per student per day' });
    await typeNumber(user, box, '0');
    expect(
      await screen.findByText('Each student can book 1 to 20 times a day.'),
    ).toBeInTheDocument();

    await typeNumber(user, box, '2');
    expect(
      screen.queryByText('Each student can book 1 to 20 times a day.'),
    ).not.toBeInTheDocument();
    expect(saveButton()).not.toHaveAttribute('aria-disabled');
  });
});

describe('Booking rules — "Each booking lasts" (#387)', () => {
  it('steps by 15 with the buttons, while the box accepts any API-valid 5-minute value', async () => {
    const user = userEvent.setup();
    renderApp('/admin/settings', { persona: 'super_admin' });
    const box = await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    expect(box).toHaveValue(60);
    // The browser's own arrow keys still move in the API's 5-minute steps.
    expect(box).toHaveAttribute('step', '5');

    await user.click(screen.getByRole('button', { name: 'Increase Each booking lasts' }));
    expect(box).toHaveValue(75);
    await user.click(screen.getByRole('button', { name: 'Increase Each booking lasts' }));
    expect(box).toHaveValue(90);
    await user.click(screen.getByRole('button', { name: 'Decrease Each booking lasts' }));
    expect(box).toHaveValue(75);

    // 20 is not a multiple of 15, but it is a number the API accepts.
    await typeNumber(user, box, '20');
    expect(
      screen.queryByText('A booking must last 15 to 240 minutes, in steps of 5.'),
    ).not.toBeInTheDocument();
    await user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.slot_duration_mins).toBe(20);
  });

  it('keeps the buttons at the API limits', async () => {
    const user = userEvent.setup();
    renderApp('/admin/settings', { persona: 'super_admin' });
    const box = await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    const decrease = screen.getByRole('button', { name: 'Decrease Each booking lasts' });
    const increase = screen.getByRole('button', { name: 'Increase Each booking lasts' });

    await typeNumber(user, box, '15');
    expect(decrease).toHaveAttribute('aria-disabled', 'true');
    await user.click(decrease);
    expect(box).toHaveValue(15);

    await typeNumber(user, box, '240');
    expect(increase).toHaveAttribute('aria-disabled', 'true');
    await user.click(increase);
    expect(box).toHaveValue(240);
  });
});

describe('Booking rules — days ahead and no court limit (#388, #389)', () => {
  it('accepts 0 days ahead and explains what it means', async () => {
    db.settings.advance_booking_days = 2;
    const user = userEvent.setup();
    renderApp('/admin/settings', { persona: 'super_admin' });
    const box = await screen.findByRole('spinbutton', {
      name: 'How far ahead students can book',
    });
    expect(screen.getByText('0 means bookings open on the same day only.')).toBeInTheDocument();
    await typeNumber(user, box, '0');
    expect(screen.queryByText('Students can book 0 to 30 days ahead.')).not.toBeInTheDocument();
    await user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.advance_booking_days).toBe(0);
  });

  it('clearing "different courts a day" saves null (no limit), without an error', async () => {
    db.settings.max_courts_per_day = 2;
    const user = userEvent.setup();
    renderApp('/admin/settings', { persona: 'super_admin' });
    const box = await screen.findByRole('spinbutton', {
      name: 'Different courts per student per day',
    });
    expect(box).toHaveValue(2);

    await typeNumber(user, box, '');
    expect(
      screen.queryByText('The courts-per-day limit must be 1 to 20, or no limit.'),
    ).not.toBeInTheDocument();
    await user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.max_courts_per_day).toBeNull();
  });
});

describe('Booking rules — the repeating-block setting has left the page (#390)', () => {
  it('drops an old max_block_series_days draft, shows no save bar, and never sends it', async () => {
    const key = `${DRAFT_PREFIX}settings:u-sonia`;
    const bodies: Record<string, unknown>[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH' && request.url.endsWith('/admin/settings')) {
        void request
          .clone()
          .json()
          .then((body: Record<string, unknown>) => bodies.push(body));
      }
    });
    sessionStorage.setItem(
      key,
      JSON.stringify({
        edits: { max_block_series_days: 30 },
        texts: {},
        base: db.settings.updated_at,
      }),
    );
    const user = userEvent.setup();
    renderApp('/admin/settings', { persona: 'super_admin' });

    expect(await screen.findByRole('spinbutton', { name: 'Each booking lasts' })).toBeVisible();
    expect(screen.queryByText(/repeating block/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: /repeat/i })).not.toBeInTheDocument();
    expect(saveBar()).not.toBeInTheDocument();
    await waitFor(() => expect(sessionStorage.getItem(key)).toBeNull());

    // A real edit now saves only itself: the old, invisible rule is not sent along.
    await typeNumber(user, screen.getByRole('spinbutton', { name: 'Each booking lasts' }), '90');
    await user.click(saveButton());
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(bodies).toEqual([expect.objectContaining({ slot_duration_mins: 90 })]);
    expect(bodies[0]).not.toHaveProperty('max_block_series_days');
    expect(db.settings.max_block_series_days).toBe(183);
  });
});
