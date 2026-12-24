import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import SettingsPage from './SettingsPage';

/**
 * Breaking the "Approved access renews every [ ] months" number box (22 Dec 2026). Whatever is
 * typed or pasted, only a whole number from 1 to 60 is ever sent; anything else shows the range
 * under the sentence, keeps the save bar up and sends nothing.
 */

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

const RANGE_ERROR = 'Approved access must last 1 to 60 months.';

function renderPage() {
  const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
  return renderRoutes([{ path: '/admin/settings', element: <SettingsPage /> }], {
    session: makeSession(me),
    queryClient: createTestQueryClient(),
    initialPath: '/admin/settings',
  });
}

function countPatches() {
  const bodies: unknown[] = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'PATCH')
      void request
        .clone()
        .json()
        .then((b) => bodies.push(b));
  });
  return bodies;
}

async function typeMonths(text: string) {
  const user = userEvent.setup();
  renderPage();
  const box = await screen.findByRole('spinbutton', { name: 'Approved access renews every' });
  await user.clear(box);
  if (text) await user.type(box, text);
  return { user, box };
}

describe('Renewal months box: what it refuses', () => {
  it.each([
    ['empty', ''],
    ['zero', '0'],
    ['one over', '61'],
    ['far over', '999999'],
    ['negative', '-3'],
    ['a fraction', '2.5'],
    ['an exponent', '1e1'],
    ['leading zeros past the limit', '0061'],
  ])('refuses %s (%j): the range shows, Save sends nothing', async (_label, text) => {
    const bodies = countPatches();
    const { user, box } = await typeMonths(text);

    expect(await screen.findByText(RANGE_ERROR)).toBeVisible();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(screen.queryByText(/Booking rules saved/)).not.toBeInTheDocument();
    expect(bodies).toEqual([]);
    expect(db.settings.verification_validity_months).toBe(6);
  });

  it('pasted words never reach the server', async () => {
    const bodies = countPatches();
    const { user, box } = await typeMonths('');
    box.focus();
    await user.paste('six months');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(bodies).toEqual([]);
    expect(db.settings.verification_validity_months).toBe(6);
  });

  it('turns Save off while the value is invalid, and the bar says why', async () => {
    const { user, box } = await typeMonths('0');
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    const save = within(bar).getByRole('button', { name: 'Save changes' });

    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(within(bar).getByText('Fix the highlighted rule before saving.')).toBeVisible();
    expect(within(bar).queryByText(/You changed/)).not.toBeInTheDocument();

    await user.clear(box);
    await user.type(box, '9');

    expect(save).not.toHaveAttribute('aria-disabled');
    expect(
      within(bar).queryByText('Fix the highlighted rule before saving.'),
    ).not.toBeInTheDocument();
    expect(within(bar).getByText('You changed 1 rule')).toBeVisible();
  });

  it('also turns Save off when the closing time is not after the opening time', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByLabelText('Courts are open from');
    const closing = screen.getByLabelText('Courts close at');

    // A real change first, so the save bar appears.
    await user.clear(closing);
    await user.type(closing, '07:00');

    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(
      await screen.findByText('Opening time must be before closing time.'),
    ).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Save changes' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(within(bar).getByText('Fix the highlighted rule before saving.')).toBeVisible();

    // Closing 09:00 is after opening 08:00: Save is back on.
    await user.clear(closing);
    await user.type(closing, '09:00');

    expect(within(bar).getByRole('button', { name: 'Save changes' })).not.toHaveAttribute(
      'aria-disabled',
    );
    expect(within(bar).getByText('You changed 1 rule')).toBeVisible();
  });

  it('the error goes as soon as the value is valid again', async () => {
    const { user, box } = await typeMonths('61');
    expect(await screen.findByText(RANGE_ERROR)).toBeVisible();

    await user.clear(box);
    await user.type(box, '60');

    expect(screen.queryByText(RANGE_ERROR)).not.toBeInTheDocument();
    expect(box).not.toHaveAttribute('aria-invalid');
  });

  it('leading zeros inside the range are read as the number (007 → 7)', async () => {
    const opened = db.settings.updated_at;
    const bodies = countPatches();
    const { user } = await typeMonths('007');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText(/Booking rules saved/)).toBeInTheDocument();
    await waitFor(() =>
      expect(bodies).toEqual([{ verification_validity_months: 7, based_on_updated_at: opened }]),
    );
  });

  it('Discard puts back the saved value and clears the error', async () => {
    const { user, box } = await typeMonths('0');
    expect(await screen.findByText(RANGE_ERROR)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Discard' }));

    expect(box).toHaveValue(6);
    expect(screen.queryByText(RANGE_ERROR)).not.toBeInTheDocument();
  });

  it('typing the saved value back means nothing changed: no save bar', async () => {
    const { box, user } = await typeMonths('9');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, '6');

    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
  });

  it('a refused save from the server still shows its message', async () => {
    const { http, HttpResponse } = await import('msw');
    const { api } = await import('@/mocks/utils');
    server.use(
      http.patch(api('/admin/settings'), () =>
        HttpResponse.json(
          { error_code: 'INVALID_SETTINGS', message: RANGE_ERROR, details: {} },
          { status: 400 },
        ),
      ),
    );
    const { user } = await typeMonths('12');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText(RANGE_ERROR)).toBeVisible();
  });
});
