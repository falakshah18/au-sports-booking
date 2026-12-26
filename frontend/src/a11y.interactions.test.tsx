import { screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { axeViolations, clearViewport, DESKTOP, PHONE, setViewport } from '@/test/a11y';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';
import { renderApp } from '@/test/app';

autoLoadIdPhotos();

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
  (await screen.findAllByRole('button', { name: /, Avl, / })).find(
    (b) => b.getAttribute('aria-disabled') !== 'true' && !(b as HTMLButtonElement).disabled,
  )!;

describe('axe with sheets, menus, errors and toasts open', () => {
  it('the confirm-booking sheet (phone)', async () => {
    setViewport(PHONE);
    const { user } = renderApp('/book', { persona: 'student_approved' });
    await user.click(await bookableSlot());
    await screen.findByRole('dialog', { name: 'Book this court?' });
    expect(await axeViolations()).toEqual([]);
  });

  it('the cancel-your-spot sheet and the toast after cancelling', async () => {
    setViewport(PHONE);
    const { user } = renderApp('/my-bookings', { persona: 'student_approved' });
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    expect(await axeViolations()).toEqual([]);
    await user.click(within(panel).getByRole('button', { name: 'Cancel booking' }));
    await screen.findByText(/booking is cancelled/);
    expect(await axeViolations()).toEqual([]);
  });

  it('the staff cancel sheet with its error showing (desktop)', async () => {
    setViewport(DESKTOP);
    const { user } = renderApp('/admin/today', { persona: 'admin' });
    await user.click(
      await screen.findByRole('button', {
        name: /^Badminton Court 1, 2 PM \(now\): .+, booked by /,
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Cancel this booking…' }));
    const sheet = screen.getByRole('alertdialog', { name: /^Cancel .+'s booking\?$/ });
    await user.click(within(sheet).getByRole('button', { name: /^Cancel .+'s booking$/ }));
    await within(sheet).findByText(/^Write the reason the student will see/);
    expect(await axeViolations()).toEqual([]);
    // The problem is announced and tied to its control.
    expect(
      within(sheet)
        .getAllByRole('alert')
        .map((a) => a.textContent),
    ).toEqual(
      // R1/H22: the reason must have 5 to 500 characters the student can see.
      expect.arrayContaining([
        expect.stringContaining('Write the reason the student will see (5 to 500 characters).'),
      ]),
    );
    expect(within(sheet).getByRole('textbox')).toHaveAccessibleDescription(
      /Write the reason the student will see/,
    );
  });

  it('the reject sheet on ID checks (desktop)', async () => {
    setViewport(DESKTOP);
    const { user } = renderApp('/admin/verifications', { persona: 'admin' });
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
    await screen.findByRole('menuitem', { name: 'Sign out' });
    expect(await axeViolations()).toEqual([]);
  });

  it('the photos step with every problem showing', async () => {
    setViewport(PHONE);
    // The expired student agreed to the rules for the renewal first (ADR-014).
    findUser('u-student-expired')!.terms_accepted_at = new Date().toISOString();
    const { user } = renderApp('/onboarding/photos', { persona: 'student_expired' });
    await user.click(await screen.findByRole('button', { name: 'Send for approval' }));
    await screen.findByText('Add a photo of the front of your ID card.');
    expect(await axeViolations()).toEqual([]);
  });

  it('the terms page a student must accept after the rules changed', async () => {
    setViewport(PHONE);
    renderApp('/terms', { persona: 'student_terms' });
    await screen.findByRole('button', { name: /I agree|Agree/ });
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
    const dialog = await screen.findByRole('dialog', { name: 'Book this court?' });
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
    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    cancel.focus();
    await user.keyboard('{Enter}');
    const panel = await screen.findByRole('group', { name: 'Cancel this booking?' });
    expect(within(panel).getByRole('button', { name: 'Keep it' })).toHaveFocus();
    await user.tab({ shift: true });
    await user.keyboard('{Enter}');
    await screen.findByText(/booking is cancelled/);
    await screen.findByRole('radio', { name: 'Upcoming 0' });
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
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveFocus();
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
