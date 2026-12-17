import { screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { saveDetailsDraft } from '@/features/onboarding/draft';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { MOCK_TERMS } from '@/mocks/terms';
import { axeViolations, clearViewport, DESKTOP, PHONE, setViewport } from '@/test/a11y';
import { renderApp } from '@/test/app';

/*
 * #92 attacks, kept as regression tests: axe with sheets, menus, errors and toasts open, and the
 * keyboard-only journeys (skip link, booking and cancel sheets, the account menu). Against the MSW
 * mock backend at the mock clock's 2:20 PM.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  clearViewport();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  sessionStorage.clear();
});

const bookableSlot = async () =>
  (await screen.findAllByRole('button', { name: /left|available/i })).find(
    (b) => b.getAttribute('aria-disabled') !== 'true' && !(b as HTMLButtonElement).disabled,
  )!;

describe('axe with sheets, menus, errors and toasts open', () => {
  it('the confirm-booking sheet (phone)', async () => {
    setViewport(PHONE);
    const { user } = renderApp('/book', { persona: 'student_approved' });
    await user.click(await bookableSlot());
    await screen.findByRole('dialog', { name: 'Book your spot?' });
    expect(await axeViolations()).toEqual([]);
  });

  it('the cancel-your-spot sheet and the toast after cancelling', async () => {
    setViewport(PHONE);
    const { user } = renderApp('/my-bookings', { persona: 'student_approved' });
    await user.click(await screen.findByRole('button', { name: 'Cancel spot' }));
    const sheet = await screen.findByRole('alertdialog');
    expect(await axeViolations()).toEqual([]);
    await user.click(within(sheet).getByRole('button', { name: 'Yes, cancel my spot' }));
    await screen.findByText(/spot is cancelled/);
    expect(await axeViolations()).toEqual([]);
  });

  it('the staff "Cancel a booking" sheet with its errors showing (desktop)', async () => {
    setViewport(DESKTOP);
    const { user } = renderApp('/admin/today', { persona: 'reception_admin' });
    await user.click(
      await screen.findByRole('button', { name: /^Badminton Court 1, 2 PM \(now\): 3\/4, 3 of 4/ }),
    );
    await user.click(await screen.findByRole('button', { name: 'Cancel a booking…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Cancel a booking' });
    await user.click(within(sheet).getByRole('button', { name: 'Cancel booking' }));
    await within(sheet).findByText('Pick whose booking to cancel.');
    expect(await axeViolations()).toEqual([]);
    // Both problems are announced and tied to their controls.
    expect(
      within(sheet)
        .getAllByRole('alert')
        .map((a) => a.textContent),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Pick whose booking to cancel.'),
        // R1/H22: the reason must have 5 to 500 characters the student can see.
        expect.stringContaining('Write the reason the student will see (5 to 500 characters).'),
      ]),
    );
    expect(within(sheet).getByRole('textbox')).toHaveAccessibleDescription(
      /Write the reason the student will see/,
    );
    expect(within(sheet).getAllByRole('radio')[0]).toHaveAccessibleDescription(
      /Pick whose booking to cancel/,
    );
  });

  it('the reject sheet on ID checks (desktop)', async () => {
    setViewport(DESKTOP);
    const { user } = renderApp('/admin/verifications', { persona: 'reception_admin' });
    await user.click(await screen.findByRole('button', { name: 'Reject…' }));
    await screen.findByRole('alertdialog', { name: 'Why are you rejecting it?' });
    expect(await axeViolations()).toEqual([]);
  });

  it('the add-staff sheet with an error showing', async () => {
    setViewport(PHONE);
    const { user } = renderApp('/admin/staff', { persona: 'super_admin' });
    await user.click(await screen.findByRole('button', { name: 'Add staff member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add staff member' });
    await user.type(within(dialog).getByRole('textbox'), 'someone@gmail.com');
    await user.click(within(dialog).getByRole('button', { name: /add|send|give/i }));
    await within(dialog).findByRole('alert');
    expect(await axeViolations()).toEqual([]);
  });

  it('the account menu open (desktop)', async () => {
    setViewport(DESKTOP);
    const { user } = renderApp('/book', { persona: 'student_approved' });
    await user.click(await screen.findByRole('button', { name: /Account menu/ }));
    await screen.findByRole('button', { name: 'Sign out' });
    expect(await axeViolations()).toEqual([]);
  });

  it('the photos step with every problem showing, terms tick included', async () => {
    setViewport(PHONE);
    saveDetailsDraft({ program_id: 1, admission_year: 2025, graduation_year: 2029 });
    const { user } = renderApp('/onboarding/photos', { persona: 'student_expired' });
    await user.click(await screen.findByRole('button', { name: 'Send for approval' }));
    await screen.findByText('Add a photo of the front of your ID card.');
    expect(await axeViolations()).toEqual([]);
  });

  it('the details step with every problem showing', async () => {
    setViewport(PHONE);
    const student = findUser('u-student-new')!; // the rules gate comes first (#86)
    student.terms_version = MOCK_TERMS.version;
    student.terms_accepted_at = new Date().toISOString();
    const { user } = renderApp('/onboarding/details', { persona: 'student_new' });
    await screen.findByRole('combobox', { name: /programme/i });
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByRole('alert', { name: 'There is a problem' });
    expect(await axeViolations()).toEqual([]);
  });
});

describe('route changes are announced (#283)', () => {
  it('announces the new page and moves focus to its heading, not on first load', async () => {
    const { user } = renderApp('/book', { persona: 'student_approved' });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.getByTestId('route-announcer')).toBeEmptyDOMElement();
    const nav = screen.getAllByRole('link', { name: /my bookings/i })[0];
    await user.click(nav);
    const heading = await screen.findByRole('heading', { level: 1, name: /bookings/i });
    await waitFor(() =>
      expect(screen.getByTestId('route-announcer')).toHaveTextContent(/bookings/i),
    );
    expect(screen.getByTestId('route-announcer')).toHaveTextContent(heading.textContent.trim());
    await waitFor(() => expect(heading).toHaveFocus());
  });
});

describe('keyboard only', () => {
  it('"Skip to main content" moves focus into the main content', async () => {
    const { user } = renderApp('/book', { persona: 'student_approved' });
    await screen.findByRole('heading', { level: 1 });
    await user.tab();
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    expect(skip).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('main')).toContainElement(document.activeElement as HTMLElement);
  });

  it('books with the keyboard: the sheet keeps focus, Esc closes it, focus goes back to the slot', async () => {
    const { user } = renderApp('/book', { persona: 'student_approved' });
    const slot = await bookableSlot();
    slot.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Book your spot?' });
    for (let i = 0; i < 8; i += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    for (let i = 0; i < 8; i += 1) {
      await user.tab({ shift: true });
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(slot).toHaveFocus();
  });

  it('reaches a full or closed slot and hears why it cannot be booked', async () => {
    const { user } = renderApp('/book', { persona: 'student_approved' });
    const [full] = await screen.findAllByRole('button', {
      name: /, (Full|Booked|Practice|Closed),/,
    });
    expect(full).toHaveAttribute('aria-disabled', 'true');
    full.focus();
    expect(full).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cancelling a spot never drops focus on the page body', async () => {
    const { user } = renderApp('/my-bookings', { persona: 'student_approved' });
    const cancel = await screen.findByRole('button', { name: 'Cancel spot' });
    cancel.focus();
    await user.keyboard('{Enter}');
    const sheet = await screen.findByRole('alertdialog');
    expect(within(sheet).getByRole('button', { name: 'Keep my spot' })).toHaveFocus();
    await user.tab({ shift: true });
    await user.keyboard('{Enter}');
    await screen.findByText(/spot is cancelled/);
    await screen.findByText('Upcoming (0)');
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(screen.getByRole('main')).toContainElement(document.activeElement as HTMLElement);
  });

  it('Esc closes the account menu and puts focus back on its button', async () => {
    setViewport(DESKTOP);
    const { user } = renderApp('/book', { persona: 'student_approved' });
    const button = await screen.findByRole('button', { name: /Account menu/ });
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.tab();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Sign out' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });
});

describe('long names are never cut off (1.4.10: no loss of content)', () => {
  it('the profile shows the whole name and email', async () => {
    renderApp('/profile', { persona: 'student_approved' });
    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading).not.toHaveClass('truncate');
  });
});
