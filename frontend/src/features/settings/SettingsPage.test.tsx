import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import SettingsPage, { HOURS_HELP, RENEWAL_HELP } from './SettingsPage';

const setBox = (input: HTMLElement, value: string) =>
  fireEvent.change(input, { target: { value } });

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

function renderPage(queryClient = createTestQueryClient()) {
  const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
  // A router: the page guards unsaved edits with useBlocker (raters, 22 Dec 2026).
  return renderRoutes([{ path: '/admin/settings', element: <SettingsPage /> }], {
    session: makeSession(me),
    queryClient,
    initialPath: '/admin/settings',
  });
}

const saveBar = () => screen.queryByRole('region', { name: 'Unsaved changes' });

describe('SettingsPage — Booking rules', () => {
  it('says under the opening hours that a change counts from when it is saved', async () => {
    renderPage();
    expect(await screen.findByText(HOURS_HELP)).toBeInTheDocument();
    expect(HOURS_HELP).toMatch(/from the moment you save/);
  });

  it('shows the save bar only when something changed', async () => {
    const user = userEvent.setup();
    renderPage();
    const length = await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    expect(saveBar()).not.toBeInTheDocument();

    setBox(length, '90');
    expect(saveBar()).toHaveTextContent('You changed 1 rule');

    // Changing it back means nothing changed.
    setBox(length, '60');
    expect(saveBar()).not.toBeInTheDocument();

    setBox(length, '90');
    setBox(screen.getByRole('spinbutton', { name: 'How far ahead students can book' }), '2');
    expect(saveBar()).toHaveTextContent('You changed 2 rules');
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(saveBar()).not.toBeInTheDocument();
    expect(length).toHaveValue(60);
    // The Discard button unmounts with the bar: focus must stay on the page, not <body>.
    expect(screen.getByRole('heading', { level: 1, name: 'Booking rules' })).toHaveFocus();
  });

  it('shows the 6-month renewal and saves only the changed rules', async () => {
    const user = userEvent.setup();
    renderPage();
    const access = await screen.findByRole('spinbutton', { name: 'Approved access renews every' });
    expect(access).toHaveValue(6);
    expect(access.parentElement).toHaveTextContent(/^Approved access renews every\s*months$/);
    expect(screen.getByText(RENEWAL_HELP)).toBeInTheDocument();
    // Never "AU" (owner, 22 Dec 2026): the University by its name.
    expect(RENEWAL_HELP).toContain('still at Ahmedabad University');
    expect(RENEWAL_HELP).not.toMatch(/\bAU\b/);
    // ADR-012: no "Not set yet" choice and no programme / academic-year end date.
    expect(screen.queryByRole('option', { name: 'Not set yet' })).not.toBeInTheDocument();
    expect(screen.queryByText(/academic year/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Academic year/ })).not.toBeInTheDocument();

    await user.clear(access);
    await user.type(access, '12');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(saveBar()).not.toBeInTheDocument();
    expect(db.settings.verification_validity_months).toBe(12);
    expect(db.audit[0].details.after).toEqual({ verification_validity_months: 12 });
  });

  it('reads the saved rules and warnings from the nested PATCH response', async () => {
    // The real API (#69): { settings, warnings }; the page must not cache the wrapper itself.
    server.use(
      http.patch(api('/admin/settings'), () =>
        HttpResponse.json({
          settings: { ...db.settings, slot_duration_mins: 90 },
          warnings: ['3 bookings later today keep their original times.'],
        }),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    const length = await screen.findByRole('spinbutton', { name: 'Each booking lasts' });

    setBox(length, '90');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(
      await screen.findByText('3 bookings later today keep their original times.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Each booking lasts' })).toHaveValue(90);
    expect(saveBar()).not.toBeInTheDocument();
  });

  it('shows the API validation error plainly', async () => {
    const user = userEvent.setup();
    renderPage();
    // A rule between two settings, as the API checks it (settings_rules.py): the late booking
    // cutoff must be shorter than a game.
    const late = await screen.findByRole('spinbutton', { name: /Late booking/ });
    setBox(screen.getByRole('spinbutton', { name: 'Each booking lasts' }), '30');
    setBox(late, '30');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText(
        'The late booking cutoff must be shorter than a booking (30 minutes).',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Not saved')).toBeInTheDocument();
    expect(saveBar()).toBeInTheDocument();
  });

  it('has no no-show rule any more', async () => {
    renderPage();
    await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    expect(screen.queryByText(/no-show/i)).not.toBeInTheDocument();
  });
});

describe('SettingsPage — terms live on their own page', () => {
  it('has no terms text box: the rules students accept are edited on Rules & regulations', async () => {
    renderPage();
    await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    expect(
      screen.queryByRole('textbox', { name: /Terms students accept/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Terms and conditions' })).not.toBeInTheDocument();
  });
});

describe('SettingsPage — "Approved access renews every" (ADR-012, 1 to 60 months)', () => {
  // A number box since 22 Dec 2026 (was a 3/6/9/12/18/24-month list): any whole month 1-60.
  const access = () => screen.findByRole('spinbutton', { name: 'Approved access renews every' });
  const RANGE_ERROR = 'Approved access must last 1 to 60 months.';
  async function typeMonths(text: string) {
    const user = userEvent.setup();
    renderPage();
    const box = await access();
    await user.clear(box);
    if (text) await user.type(box, text);
    return { user, box };
  }

  it('is a whole-number box from 1 to 60, followed by "months"', async () => {
    renderPage();
    const box = await access();
    expect(box).toHaveAttribute('type', 'number');
    expect(box).toHaveAttribute('inputmode', 'numeric');
    expect(box).toHaveAttribute('min', '1');
    expect(box).toHaveAttribute('max', '60');
    expect(box).toHaveAttribute('step', '1');
    expect(box.parentElement).toHaveTextContent(/months$/);
    expect(screen.queryByRole('combobox', { name: 'Approved access renews every' })).toBeNull();
  });

  it.each([
    [1, 'month'],
    [7, 'months'],
    [60, 'months'],
  ])('shows any saved value (%s) with the right word after it: "%s"', async (months, word) => {
    db.settings.verification_validity_months = months;
    renderPage();
    const box = await access();
    expect(box).toHaveValue(months);
    expect(box.parentElement!.textContent.trim().endsWith(word)).toBe(true);
    expect(box.parentElement!.textContent).not.toMatch(/1 months/);
  });

  it('takes a month the old list never offered (7) and saves it as a number', async () => {
    const { user } = await typeMonths('7');
    expect(screen.queryByText(RANGE_ERROR)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.verification_validity_months).toBe(7);
  });

  it('saves the period as a number and refetches /me, so student copy follows', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.me, makeMe());
    const user = userEvent.setup();
    renderPage(queryClient);
    const box = await access();
    await user.clear(box);
    await user.type(box, '3');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.verification_validity_months).toBe(3);
    expect(typeof db.settings.verification_validity_months).toBe('number');
    await waitFor(() => expect(queryClient.getQueryState(queryKeys.me)?.isInvalidated).toBe(true));
  });

  it.each([
    ['null', null],
    ['0', 0],
    ['a string', '6'],
  ])(
    'a saved period that breaks the contract (%s) does not break the page or get re-sent',
    async (_label, months) => {
      db.settings.verification_validity_months = months as number;
      const bodies: unknown[] = [];
      server.events.on('request:start', ({ request }) => {
        if (request.method === 'PATCH')
          void request
            .clone()
            .json()
            .then((b) => bodies.push(b));
      });
      const user = userEvent.setup();
      renderPage();
      await access();
      const length = screen.getByRole('spinbutton', { name: 'Each booking lasts' });
      setBox(length, '90');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      // Only the changed rule is sent, so the bad stored value is not echoed back.
      expect(
        await screen.findByText(/Booking rules saved|Approved access must last 1 to 60 months/),
      ).toBeInTheDocument();
      expect(bodies).toEqual([
        { slot_duration_mins: 90, based_on_updated_at: db.settings.updated_at },
      ]);
      server.events.removeAllListeners();
    },
  );

  it('a double click on "Save changes" sends one PATCH and shows one toast', async () => {
    let patches = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH' && request.url.endsWith('/admin/settings')) patches += 1;
    });
    const user = userEvent.setup();
    renderPage();
    const box = await access();
    await user.clear(box);
    await user.type(box, '12');
    // The button turns busy (disabled) after the first click, before the second one lands.
    await user.dblClick(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(patches).toBe(1);
    server.events.removeAllListeners();
  });
});

describe('SettingsPage — stepper and number text boxes (#387, #388, #389, #390)', () => {
  it('steps "Each booking lasts" by 15 mins with +/- and rejects non-15 steps (#387)', async () => {
    const user = userEvent.setup();
    renderPage();
    const box = await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    expect(box).toHaveValue(60);

    await user.click(screen.getByRole('button', { name: 'Increase Each booking lasts' }));
    expect(box).toHaveValue(75);
    await user.click(screen.getByRole('button', { name: 'Decrease Each booking lasts' }));
    await user.click(screen.getByRole('button', { name: 'Decrease Each booking lasts' }));
    expect(box).toHaveValue(45);

    setBox(box, '20');
    expect(
      await screen.findByText('Each booking must last 15 to 240 minutes, in 15-minute steps.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('uses a 0-30 number box for advance booking days and explains 0 below (#388)', async () => {
    const user = userEvent.setup();
    renderPage();
    const box = await screen.findByRole('spinbutton', { name: 'How far ahead students can book' });
    expect(box).toHaveValue(0);
    expect(screen.getByText('Use 0 so students can only book on the same day.')).toBeVisible();

    setBox(box, '31');
    expect(await screen.findByText('Students can book 0 to 30 days ahead.')).toBeVisible();

    setBox(box, '5');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.advance_booking_days).toBe(5);
  });

  it('uses number boxes for daily quota, different courts, cutoffs, and reminders (#389)', async () => {
    const user = userEvent.setup();
    renderPage();
    const quota = await screen.findByRole('spinbutton', { name: 'Bookings per student per day' });
    const courts = screen.getByRole('spinbutton', { name: 'Different courts per student per day' });
    const walkIn = screen.getByRole('spinbutton', {
      name: 'Late booking: minutes that must be left',
    });
    const cancel = screen.getByRole('spinbutton', {
      name: 'Self-cancelling ends this long before the start',
    });
    const reminder = screen.getByRole('spinbutton', { name: 'Reminder before access ends' });

    expect(quota).toHaveValue(1);
    expect(courts).toHaveValue(null);
    expect(walkIn).toHaveValue(15);
    expect(cancel).toHaveValue(30);
    expect(reminder).toHaveValue(30);

    setBox(quota, '4');
    setBox(courts, '2');
    setBox(reminder, '21');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings).toMatchObject({
      default_daily_quota: 4,
      max_courts_per_day: 2,
      expiry_reminder_days: 21,
    });
  });

  it('removes "A repeating block can last up to" from Booking rules (#390)', async () => {
    renderPage();
    await screen.findByRole('spinbutton', { name: 'Each booking lasts' });
    expect(screen.queryByText(/A repeating block can last up to/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', { name: 'Longest repeating block' }),
    ).not.toBeInTheDocument();
  });
});
