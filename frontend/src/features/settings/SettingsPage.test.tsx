import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { TERMS_MAX_LENGTH } from '@/lib/constants';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { DEFAULT_TERMS_TEXT } from '@/mocks/terms';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderWithProviders } from '@/test/utils';
import SettingsPage, { HOURS_HELP, RENEWAL_HELP } from './SettingsPage';

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

function renderPage(queryClient = createTestQueryClient()) {
  const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
  return renderWithProviders(<SettingsPage />, { session: makeSession(me), queryClient });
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
    const length = await screen.findByRole('combobox', { name: 'Each booking lasts' });
    expect(saveBar()).not.toBeInTheDocument();

    await user.selectOptions(length, '90');
    expect(saveBar()).toHaveTextContent('You changed 1 rule');

    // Changing it back means nothing changed.
    await user.selectOptions(length, '60');
    expect(saveBar()).not.toBeInTheDocument();

    await user.selectOptions(length, '90');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'How far ahead students can book' }),
      '2',
    );
    expect(saveBar()).toHaveTextContent('You changed 2 rules');
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(saveBar()).not.toBeInTheDocument();
    expect(length).toHaveValue('60');
  });

  it('shows the 6-month renewal and saves only the changed rules', async () => {
    const user = userEvent.setup();
    renderPage();
    const access = await screen.findByRole('combobox', { name: 'Approved access lasts' });
    expect(access).toHaveDisplayValue('6 months');
    expect(screen.getByText(RENEWAL_HELP)).toBeInTheDocument();
    // ADR-012: no "Not set yet" choice and no programme / academic-year end date.
    expect(screen.queryByRole('option', { name: 'Not set yet' })).not.toBeInTheDocument();
    expect(screen.queryByText(/academic year/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Academic year/ })).not.toBeInTheDocument();

    await user.selectOptions(access, '12');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(saveBar()).not.toBeInTheDocument();
    expect(db.settings.verification_validity_months).toBe(12);
    expect(db.audit[0].details.after).toEqual({ verification_validity_months: 12 });
  });

  it('shows the API validation error plainly', async () => {
    const user = userEvent.setup();
    renderPage();
    const terms = await screen.findByRole('textbox', { name: /Terms students accept/ });
    // Pasted text longer than the API allows (the textarea's maxLength is only a hint).
    fireEvent.change(terms, { target: { value: 'a'.repeat(TERMS_MAX_LENGTH + 1) } });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText(`The terms can be at most ${TERMS_MAX_LENGTH} characters.`),
    ).toBeInTheDocument();
    expect(screen.getByText('Not saved')).toBeInTheDocument();
    expect(saveBar()).toBeInTheDocument();
    expect(db.settings.terms_text).toBe(DEFAULT_TERMS_TEXT);
  });

  it('has no no-show rule any more', async () => {
    renderPage();
    await screen.findByRole('combobox', { name: 'Each booking lasts' });
    expect(screen.queryByText(/no-show/i)).not.toBeInTheDocument();
  });
});

describe('SettingsPage — Terms and conditions', () => {
  const TERMS = 'Wear non-marking shoes.\n\nLeave the court on time for the next group.';

  it('shows the current terms in their own section', async () => {
    db.settings.terms_text = TERMS;
    renderPage();
    const section = await screen.findByRole('region', { name: 'Terms and conditions' });
    const terms = within(section).getByRole('textbox', { name: /Terms students accept/ });
    expect(terms).toHaveValue(TERMS);
    expect(terms).toHaveAttribute('maxlength', String(TERMS_MAX_LENGTH));
    expect(
      within(section).getByText(/Every student reads and accepts these after their ID is approved/),
    ).toBeInTheDocument();
  });

  it('blank terms show an error and are never sent', async () => {
    let patches = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH') patches += 1;
    });
    const user = userEvent.setup();
    renderPage();
    const terms = await screen.findByRole('textbox', { name: /Terms students accept/ });
    await user.clear(terms);
    await user.type(terms, '   ');
    expect(screen.getByText('Write the terms students must accept.')).toBeInTheDocument();
    expect(saveBar()).toHaveTextContent('You changed 1 rule');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(patches).toBe(0);
    expect(screen.queryByText(/Booking rules saved/)).not.toBeInTheDocument();
    expect(db.settings.terms_text).toBe(DEFAULT_TERMS_TEXT);
    server.events.removeAllListeners();
  });

  it('saves new terms (students re-accept at their next approval or renewal)', async () => {
    const user = userEvent.setup();
    renderPage();
    const terms = await screen.findByRole('textbox', { name: /Terms students accept/ });
    await user.clear(terms);
    await user.type(terms, 'Book only for your own group.');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(db.settings.terms_text).toBe('Book only for your own group.');
    expect(db.audit[0].details.after).toEqual({ terms_text: 'Book only for your own group.' });
    // Like the API: changing the text alone doesn't ask approved students again.
    expect(db.users.find((u) => u.id === 'u-student-approved')?.terms_accepted_at).not.toBeNull();
  });
});

describe('SettingsPage — "Approved access lasts" (ADR-012, 1 to 60 months)', () => {
  const access = () => screen.findByRole('combobox', { name: 'Approved access lasts' });
  const optionLabels = (select: HTMLElement) =>
    within(select)
      .getAllByRole('option')
      .map((o) => [o.getAttribute('value'), o.textContent]);

  it('offers whole months inside 1-60 only, and nothing empty', async () => {
    renderPage();
    const select = await access();
    expect(optionLabels(select)).toEqual([
      ['3', '3 months'],
      ['6', '6 months'],
      ['9', '9 months'],
      ['12', '12 months'],
      ['18', '18 months'],
      ['24', '24 months'],
    ]);
  });

  it.each([
    [1, '1 month'],
    [7, '7 months'],
    [60, '60 months'],
  ])('keeps an unusual saved value (%s) selectable and in order: "%s"', async (months, label) => {
    db.settings.verification_validity_months = months;
    renderPage();
    const select = await access();
    expect(select).toHaveDisplayValue(label);
    const values = optionLabels(select).map(([value]) => Number(value));
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(values).toContain(months);
  });

  it('saves the period as a number and refetches /me, so student copy follows', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.me, makeMe());
    const user = userEvent.setup();
    renderPage(queryClient);
    await user.selectOptions(await access(), '3');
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
      const length = screen.getByRole('combobox', { name: 'Each booking lasts' });
      await user.selectOptions(length, '90');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      // Only the changed rule is sent, so the bad stored value is not echoed back.
      expect(
        await screen.findByText(/Booking rules saved|Approved access must last 1 to 60 months/),
      ).toBeInTheDocument();
      expect(bodies).toEqual([{ slot_duration_mins: 90 }]);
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
    await user.selectOptions(await access(), '12');
    // The button turns busy (disabled) after the first click, before the second one lands.
    await user.dblClick(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    expect(patches).toBe(1);
    server.events.removeAllListeners();
  });
});
