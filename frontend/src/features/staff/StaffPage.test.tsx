import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import StaffPage from './StaffPage';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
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

/** Signed in as Ravi Kumar, an Admin. */
function renderAsAdmin() {
  setPersonaId('admin');
  const me = makeMe({
    id: 'u-ravi',
    email: 'ravi.kumar@ahduni.edu.in',
    role: 'admin',
    full_name: 'Ravi Kumar',
  });
  return renderWithProviders(<StaffPage />, { session: makeSession(me) });
}

describe('StaffPage — Add staff member (Super admin)', () => {
  it('pre-selects Admin, shows what each role can do, and repeats the choice on the button', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Ravi Kumar');

    const blockRow = screen.getByRole('row', { name: /Cancel bookings and block courts/ });
    const cells = within(blockRow).getAllByRole('cell');
    expect(cells).toHaveLength(2);
    expect(cells[0]).toHaveTextContent('Can do');
    expect(cells[1]).toHaveTextContent('Can do');
    const rulesRow = screen.getByRole('row', { name: /Change booking rules/ });
    expect(
      within(rulesRow)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['Can do', 'No']);
    expect(screen.queryByText(/View only|Reception admin/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add staff member' }));

    const dialog = await screen.findByRole('dialog', { name: 'Add staff member' });
    expect(within(dialog).getAllByRole('radio')).toHaveLength(2);
    expect(within(dialog).getByRole('radio', { name: /^Admin/ })).toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Add as Admin' })).toBeInTheDocument();
    expect(within(dialog).getByText(/block courts, add Admins/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('radio', { name: /^Super admin/ }));
    expect(within(dialog).getByRole('button', { name: 'Add as Super admin' })).toBeInTheDocument();
  });

  it('asks once more before granting Super admin', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Ravi Kumar');
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add staff member' });

    await user.type(
      within(dialog).getByLabelText(/Their Ahmedabad University email/),
      'meera.coach@ahduni.edu.in',
    );
    await user.click(within(dialog).getByRole('radio', { name: /^Super admin/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add as Super admin' }));

    const confirm = await screen.findByRole('alertdialog', {
      name: 'Make meera.coach@ahduni.edu.in a Super admin?',
    });
    expect(
      within(confirm).getByText(/the booking rules \(hours, slot length, limits and the terms/),
    ).toBeInTheDocument();
    // Nothing is saved until they confirm.
    expect(db.users.some((u) => u.email === 'meera.coach@ahduni.edu.in')).toBe(false);

    await user.click(within(confirm).getByRole('button', { name: 'Yes, add as Super admin' }));
    expect(
      await screen.findByText(/Added meera.coach@ahduni.edu.in as Super admin/),
    ).toBeInTheDocument();
    expect(db.users.find((u) => u.email === 'meera.coach@ahduni.edu.in')?.role).toBe('super_admin');
  });

  it('shows ALREADY_STAFF and LAST_SUPER_ADMIN plainly', async () => {
    // Raters, 22 Dec 2026: the last signed-in Super admin is no longer offered a demotion, so the
    // 409 is only seen with a list that was out of date: Ravi was a Super admin when the list
    // loaded, and is not any more when Sonia saves.
    const ravi = db.users.find((u) => u.id === 'u-ravi')!;
    ravi.role = 'super_admin';
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Ravi Kumar');
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add staff member' });
    await user.type(
      within(dialog).getByLabelText(/Their Ahmedabad University email/),
      'ravi.kumar@ahduni.edu.in',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add as Admin' }));
    expect(
      await within(dialog).findByText('This person is already on the staff list.'),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: /Change role for Sonia Mehta/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Change role for Sonia Mehta' });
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

  it('offers Change role on every row, Super admins included', async () => {
    renderPage();
    await screen.findByText('Ravi Kumar');
    for (const name of ['Sonia Mehta', 'Ravi Kumar', 'Pooja Desai']) {
      expect(screen.getByRole('button', { name: `Change role for ${name}` })).toBeInTheDocument();
    }
  });
});

describe('StaffPage — as an Admin', () => {
  it('adds only Admins: the sheet says so and offers no role choice', async () => {
    const user = userEvent.setup();
    renderAsAdmin();
    await screen.findByText('Pooja Desai');
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add staff member' });

    expect(within(dialog).getByText(/They join as an/)).toHaveTextContent(
      'They join as an Admin: they can do everything except change the booking rules. Only a Super admin can add another Super admin.',
    );
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Super admin/ })).not.toBeInTheDocument();

    await user.type(
      within(dialog).getByLabelText(/Their Ahmedabad University email/),
      'neha.desk@ahduni.edu.in',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add as Admin' }));
    expect(await screen.findByText(/Added neha.desk@ahduni.edu.in as Admin/)).toBeInTheDocument();
    expect(db.users.find((u) => u.email === 'neha.desk@ahduni.edu.in')?.role).toBe('admin');
  });

  it('shows no Change role or Manage button on Super admin rows', async () => {
    renderAsAdmin();
    await screen.findByText('Pooja Desai');
    expect(screen.queryByRole('button', { name: /Sonia Mehta/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Change role/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Change role')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manage Pooja Desai' })).toBeInTheDocument();
  });

  it('can remove an Admin but not change their role', async () => {
    const user = userEvent.setup();
    renderAsAdmin();
    await screen.findByText('Pooja Desai');
    await user.click(screen.getByRole('button', { name: 'Manage Pooja Desai' }));
    const sheet = await screen.findByRole('dialog', { name: 'Pooja Desai' });
    expect(
      within(sheet).getByText(
        "Pooja Desai is an Admin. Only a Super admin can change someone's role.",
      ),
    ).toBeInTheDocument();
    expect(within(sheet).queryByRole('radio')).not.toBeInTheDocument();

    await user.click(within(sheet).getByRole('button', { name: 'Remove from staff' }));
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Remove Pooja Desai from staff?',
    });
    await user.click(within(confirm).getByRole('button', { name: 'Remove Pooja' }));
    expect(await screen.findByText('Pooja Desai no longer has staff access.')).toBeInTheDocument();
    expect(db.users.find((u) => u.id === 'u-pooja')?.role).toBe('student');
  });

  it('speaks to the Admin on their own row', async () => {
    const user = userEvent.setup();
    renderAsAdmin();
    await screen.findByText('Pooja Desai');
    await user.click(screen.getByRole('button', { name: 'Manage Ravi Kumar' }));
    const sheet = await screen.findByRole('dialog', { name: 'Ravi Kumar' });
    expect(
      within(sheet).getByText("You are an Admin. Only a Super admin can change someone's role."),
    ).toBeInTheDocument();
  });
});

describe('StaffPage — "Not signed in yet" (#89)', () => {
  it('tags someone added who has not signed in yet, from pending_first_sign_in, and names them by email', async () => {
    renderPage();
    const list = await screen.findByRole('region', { name: 'Staff list' });
    const kunal = within(list)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('kunal.shah@ahduni.edu.in'))!;
    expect(within(kunal).getByText('Not signed in yet', { selector: 'span' })).toBeInTheDocument();
    expect(
      within(kunal).getByText('kunal.shah@ahduni.edu.in', { selector: 'span' }),
    ).toBeInTheDocument();
    const ravi = within(list)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('Ravi Kumar'))!;
    expect(
      within(ravi).queryByText('Not signed in yet', { selector: 'span' }),
    ).not.toBeInTheDocument();
  });
});

/* Raters 22 Dec 2026 (android A17, desktop D13; coordinator: keep the rule, confirm in words). */
describe('StaffPage — removing yourself and long emails', () => {
  it('an Admin removing themselves is told plainly, by name, that they lose staff access', async () => {
    const user = userEvent.setup();
    renderAsAdmin();
    await screen.findByText('Pooja Desai');
    await user.click(screen.getByRole('button', { name: 'Manage Ravi Kumar' }));
    const sheet = await screen.findByRole('dialog', { name: 'Ravi Kumar' });
    await user.click(within(sheet).getByRole('button', { name: 'Remove from staff' }));

    const confirm = await screen.findByRole('alertdialog', {
      name: 'Remove yourself from staff?',
    });
    expect(
      within(confirm).getByText(
        /You are removing yourself \(Ravi Kumar\) — you'll lose staff access/,
      ),
    ).toBeInTheDocument();
    // Nothing is sent until "Remove myself"; "Keep my access" leaves everything as it was.
    await user.click(within(confirm).getByRole('button', { name: 'Keep my access' }));
    expect(db.users.find((u) => u.id === 'u-ravi')?.role).toBe('admin');

    await user.click(within(sheet).getByRole('button', { name: 'Remove from staff' }));
    const again = await screen.findByRole('alertdialog', { name: 'Remove yourself from staff?' });
    await user.click(within(again).getByRole('button', { name: 'Remove myself' }));
    expect(await screen.findByText('You no longer have staff access.')).toBeInTheDocument();
    expect(db.users.find((u) => u.id === 'u-ravi')?.role).toBe('student');
  });

  it('removing someone else still names them, never "yourself"', async () => {
    const user = userEvent.setup();
    renderAsAdmin();
    await screen.findByText('Pooja Desai');
    await user.click(screen.getByRole('button', { name: 'Manage Pooja Desai' }));
    const sheet = await screen.findByRole('dialog', { name: 'Pooja Desai' });
    await user.click(within(sheet).getByRole('button', { name: 'Remove from staff' }));
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Remove Pooja Desai from staff?',
    });
    expect(within(confirm).queryByText(/yourself/)).not.toBeInTheDocument();
    expect(within(confirm).getByRole('button', { name: 'Keep them' })).toBeInTheDocument();
  });

  it('an invite not signed in yet shows its email once, cut short with the whole address on hover', async () => {
    renderPage();
    const list = await screen.findByRole('region', { name: 'Staff list' });
    const kunal = within(list)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('kunal.shah@ahduni.edu.in'))!;
    expect(within(kunal).getAllByText('kunal.shah@ahduni.edu.in')).toHaveLength(1);
    const email = within(kunal).getByText('kunal.shah@ahduni.edu.in');
    expect(email).toHaveClass('truncate');
    expect(email).toHaveAttribute('title', 'kunal.shah@ahduni.edu.in');
  });

  it("a named member's email is cut short, never broken mid-word", async () => {
    renderPage();
    const list = await screen.findByRole('region', { name: 'Staff list' });
    const ravi = within(list)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('Ravi Kumar'))!;
    const email = within(ravi).getByText('ravi.kumar@ahduni.edu.in');
    expect(email).toHaveClass('truncate');
    expect(email).not.toHaveClass('wrap-anywhere');
    expect(email).toHaveAttribute('title', 'ravi.kumar@ahduni.edu.in');
  });
});
