import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import StaffPage from './StaffPage';

/* Super admin raters, 22 Dec 2026: Staff & roles. */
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

function renderPage() {
  const me = makeMe({
    id: 'u-sonia',
    email: 'sonia.mehta@ahduni.edu.in',
    role: 'super_admin',
    full_name: 'Sonia Mehta',
  });
  return renderWithProviders(<StaffPage />, { session: makeSession(me) });
}

/** Give Ravi two bookings that have not ended, one that has, and one he cancelled. */
function giveRaviBookings() {
  const now = mockNow().getTime();
  const base = db.bookings.find((b) => b.status === 'CONFIRMED')!;
  const make = (startOffsetH: number, status: 'CONFIRMED' | 'CANCELLED_BY_USER') => ({
    ...base,
    id: `b-ravi-${startOffsetH}-${status}`,
    user_id: 'u-ravi',
    start_time: new Date(now + startOffsetH * 3_600_000).toISOString(),
    end_time: new Date(now + (startOffsetH + 1) * 3_600_000).toISOString(),
    status,
  });
  db.bookings.push(make(24, 'CONFIRMED'), make(48, 'CONFIRMED'), make(-30, 'CONFIRMED'));
  db.bookings.push(make(72, 'CANCELLED_BY_USER'));
}

function requests(method: string, path: RegExp) {
  const seen: string[] = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method === method && path.test(new URL(request.url).pathname)) {
      seen.push(request.url);
    }
  });
  return seen;
}

async function openSheet(name: string) {
  const user = userEvent.setup();
  renderPage();
  await screen.findByText('Ravi Kumar');
  await user.click(screen.getByRole('button', { name: `Change role for ${name}` }));
  const sheet = await screen.findByRole('dialog', { name: `Change role for ${name}` });
  return { user, sheet };
}

describe('Staff & roles — raters, 22 Dec 2026', () => {
  it('removing someone says how many of their upcoming bookings will be cancelled', async () => {
    giveRaviBookings();
    const { user, sheet } = await openSheet('Ravi Kumar');
    await user.click(within(sheet).getByRole('button', { name: 'Remove from staff' }));
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Remove Ravi Kumar from staff?',
    });
    expect(confirm).toHaveTextContent('Their 2 upcoming bookings will be cancelled');
    await user.click(within(confirm).getByRole('button', { name: 'Remove Ravi' }));
    expect(
      await screen.findByText(
        'Ravi Kumar no longer has staff access. Their 2 upcoming bookings were cancelled.',
      ),
    ).toBeInTheDocument();
  });

  it('with no upcoming bookings, the confirm and the toast do not mention bookings', async () => {
    const { user, sheet } = await openSheet('Pooja Desai');
    await user.click(within(sheet).getByRole('button', { name: 'Remove from staff' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).not.toHaveTextContent(/booking/i);
    await user.click(within(confirm).getByRole('button', { name: 'Remove Pooja' }));
    const toast = await screen.findByText('Pooja Desai no longer has staff access.');
    expect(toast.textContent).not.toMatch(/booking/i);
  });

  it('a triple tap on Remove sends one DELETE', async () => {
    const deletes = requests('DELETE', /\/admin\/staff\//);
    const { user, sheet } = await openSheet('Pooja Desai');
    await user.click(within(sheet).getByRole('button', { name: 'Remove from staff' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.tripleClick(within(confirm).getByRole('button', { name: 'Remove Pooja' }));
    await screen.findByText('Pooja Desai no longer has staff access.');
    expect(deletes).toHaveLength(1);
  });

  it('a double tap on "Yes, make Super admin" sends one PATCH', async () => {
    const patches = requests('PATCH', /\/admin\/staff\//);
    const { user, sheet } = await openSheet('Ravi Kumar');
    await user.click(within(sheet).getByRole('radio', { name: /^Super admin/ }));
    await user.click(within(sheet).getByRole('button', { name: 'Change to Super admin' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.dblClick(within(confirm).getByRole('button', { name: 'Yes, make Super admin' }));
    await screen.findByText(/Ravi Kumar is now Super admin/);
    expect(patches).toHaveLength(1);
  });

  it('the last signed-in Super admin is not offered a demotion or removal, and is told why', async () => {
    const { sheet } = await openSheet('Sonia Mehta');
    expect(within(sheet).queryByRole('radio')).not.toBeInTheDocument();
    expect(
      within(sheet).queryByRole('button', { name: 'Remove from staff' }),
    ).not.toBeInTheDocument();
    expect(sheet).toHaveTextContent(
      'You are the only Super admin who has signed in, so your role stays until another Super admin signs in. Make someone else a Super admin first.',
    );
    expect(
      within(sheet).queryByRole('button', { name: /^(Change to|Keep as)/ }),
    ).not.toBeInTheDocument();
  });

  it('the server still refuses if the list was out of date (409 LAST_SUPER_ADMIN shown)', async () => {
    // A second signed-in Super admin when the page loads, gone by the time Sonia saves.
    const ravi = db.users.find((u) => u.id === 'u-ravi')!;
    ravi.role = 'super_admin';
    const { user, sheet } = await openSheet('Sonia Mehta');
    ravi.role = 'admin';
    await user.click(within(sheet).getByRole('radio', { name: /^Admin/ }));
    await user.click(within(sheet).getByRole('button', { name: 'Change to Admin' }));
    expect(
      await within(sheet).findByText(
        "You can't remove the last Super admin. Make someone else a Super admin first.",
      ),
    ).toBeInTheDocument();
    expect(db.users.find((u) => u.id === 'u-sonia')?.role).toBe('super_admin');
  });

  it('refuses a + address before sending it, saying why', async () => {
    const posts = requests('POST', /\/admin\/staff$/);
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Ravi Kumar');
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add staff member' });
    await user.type(
      within(dialog).getByLabelText(/Their Ahmedabad University email/),
      'sunita.rao+sports@ahduni.edu.in',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add as Admin' }));
    expect(
      within(dialog).getByText(
        'Use their main @ahduni.edu.in address, without a + part: Google signs them in with that address.',
      ),
    ).toBeVisible();
    expect(posts).toEqual([]);
  });

  it('the role table is a list of roles on a phone, so no role is hidden off the edge', async () => {
    renderPage();
    const section = await screen.findByRole('region', { name: 'What each role can do' });
    // Phone: one card per role, each listing what it can and cannot do (no sideways scroll).
    const phone = within(section).getByTestId('role-matrix-phone');
    expect(phone.className).toMatch(/sm:hidden/);
    const roles = within(phone).getAllByRole('heading', { level: 3 });
    expect(roles.map((h) => h.textContent)).toEqual(['Super admin can:', 'Admin can:']);
    // Wider screens keep the table.
    expect(within(section).getByRole('table').parentElement).toHaveClass('hidden', 'sm:block');
  });
});

describe('Change role — a role tapped while the save is on its way', () => {
  it('tapping another role still confirms the change and closes the sheet', async () => {
    // A second signed-in Super admin, so Ravi can be demoted without the extra confirm step.
    db.users.find((u) => u.id === 'u-ravi')!.role = 'super_admin';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let patches = 0;
    server.use(
      http.patch(api('/admin/staff/:id'), async () => {
        patches += 1;
        await gate;
        return undefined; // fall through to the mock backend
      }),
    );
    const { user, sheet } = await openSheet('Ravi Kumar');
    await user.click(within(sheet).getByRole('radio', { name: /^Admin/ }));
    await user.click(within(sheet).getByRole('button', { name: 'Change to Admin' }));
    await waitFor(() => expect(patches).toBe(1));

    // Tapping another role card while the PATCH is on its way must not reset the mutation.
    await user.click(within(sheet).getByRole('radio', { name: /^Super admin/ }));

    release();
    expect(await screen.findByText(/Ravi Kumar is now Admin/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(patches).toBe(1);
  });
});
