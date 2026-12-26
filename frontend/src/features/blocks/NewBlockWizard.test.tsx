import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '@/mocks/node';
import { resetDb } from '@/mocks/db';
import { setPersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { clearViewport, PHONE, setViewport } from '@/test/a11y';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import BlocksPage from './BlocksPage';

vi.setConfig({ testTimeout: 20_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  clearViewport();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
  setViewport(PHONE);
});

async function openStep2() {
  const user = userEvent.setup();
  const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
  renderWithProviders(<BlocksPage />, { session: makeSession(me) });
  await user.click(await screen.findByRole('button', { name: /new block/i }));
  const dialog = await screen.findByRole('dialog', { name: 'New block' });
  await user.click(await within(dialog).findByRole('button', { name: 'Lawn tennis Court 1' }));
  await user.click(within(dialog).getByRole('button', { name: 'Next: when' }));
  await within(dialog).findByLabelText('Starts');
  return { user, dialog };
}

describe('New block wizard — error summary (#278)', () => {
  it('lists the "when" problems, focuses the summary and links to the fields', async () => {
    const { user, dialog } = await openStep2();
    expect(within(dialog).queryByRole('alert', { name: 'There is a problem' })).toBeNull();

    fireEvent.change(within(dialog).getByLabelText('Starts'), { target: { value: '' } });
    fireEvent.change(within(dialog).getByLabelText(/^First day/), { target: { value: '' } });
    await user.click(within(dialog).getByRole('button', { name: 'Next: reason & check' }));

    const summary = within(dialog).getByRole('alert', { name: 'There is a problem' });
    expect(summary).toHaveFocus();
    expect(
      within(summary)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['Pick the first day.', 'Pick a start and an end time.']);
    // Still on step 2.
    expect(within(dialog).getByText('Step 2 of 3')).toBeInTheDocument();

    await user.click(within(summary).getByRole('link', { name: 'Pick a start and an end time.' }));
    expect(within(dialog).getByLabelText('Starts')).toHaveFocus();
    await user.click(within(summary).getByRole('link', { name: 'Pick the first day.' }));
    expect(within(dialog).getByLabelText(/^First day/)).toHaveFocus();
  });

  it('links a weekday error to the day group', async () => {
    const { user, dialog } = await openStep2();
    await user.click(within(dialog).getByRole('switch', { name: 'Repeat every week' }));
    // Unpick the one preselected day.
    const pressed = within(dialog)
      .getAllByRole('button', { pressed: true })
      .filter((b) => /day$/.test(b.getAttribute('aria-label') ?? ''));
    for (const day of pressed) await user.click(day);
    await user.click(within(dialog).getByRole('button', { name: 'Next: reason & check' }));
    const summary = within(dialog).getByRole('alert', { name: 'There is a problem' });
    await user.click(
      within(summary).getByRole('link', { name: 'Pick at least one day of the week.' }),
    );
    expect(within(dialog).getByRole('group', { name: 'Repeat on these days' })).toHaveFocus();
  });

  it('moves on to step 3 with no summary when step 2 is complete', async () => {
    const { user, dialog } = await openStep2();
    await user.click(within(dialog).getByRole('button', { name: 'Next: reason & check' }));
    expect(await within(dialog).findByText('Step 3 of 3')).toBeInTheDocument();
    expect(within(dialog).queryByRole('alert', { name: 'There is a problem' })).toBeNull();
  });
});

/* Raters, 22 Dec 2026 (SA-IPH-01): an iPhone held sideways puts the notch over the wizard's
   edges; its bar, body and footer keep clear of the safe areas. */
describe('New block wizard — safe areas', () => {
  it('pads the bar, the body and the footer by the safe-area insets', async () => {
    const user = userEvent.setup();
    const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
    renderWithProviders(<BlocksPage />, { session: makeSession(me) });
    await user.click(await screen.findByRole('button', { name: /new block/i }));
    const dialog = await screen.findByRole('dialog', { name: 'New block' });
    const header = dialog.querySelector('header')!;
    expect(header.className).toContain('pt-[env(safe-area-inset-top)]');
    expect(header.firstElementChild!.className).toContain('env(safe-area-inset-left)');
    expect(header.firstElementChild!.className).toContain('env(safe-area-inset-right)');
    const footer = dialog.querySelector('footer')!;
    expect(footer.className).toContain('env(safe-area-inset-left)');
    expect(footer.className).toContain('env(safe-area-inset-right)');
    const body = header.nextElementSibling!;
    expect(body.className).toContain('env(safe-area-inset-left)');
  });
});

/* QA 26 Dec 2026, round 3: the wizard's bar was a fixed 56 px (`h-appbar`). At 200% text "New
   block" wraps to two lines and the 2.75rem back button is 88 px, so both spilled over the top of
   the screen and over the progress bar. Like the other app bars it is now at least 56 px and grows
   with what is in it (F-06). e2e/layout-staff-bar.spec.ts measures it in Chromium and WebKit. */
describe('New block wizard — the bar at large text', () => {
  it('is at least 56 px and grows with its title instead of spilling', async () => {
    const user = userEvent.setup();
    const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
    renderWithProviders(<BlocksPage />, { session: makeSession(me) });
    await user.click(await screen.findByRole('button', { name: /new block/i }));
    const dialog = await screen.findByRole('dialog', { name: 'New block' });
    const row = dialog.querySelector('header')!.firstElementChild!;
    expect(row).toHaveClass('min-h-appbar', 'items-center');
    expect(row).not.toHaveClass('h-appbar');
    // The title wraps between its words and keeps the longer one whole ("New" / "block"): no
    // min-w-0, which let it shrink to a letter a line beside "Step 1 of 3".
    const title = within(row as HTMLElement).getByText('New block');
    expect(title).toHaveClass('flex-1');
    expect(title).not.toHaveClass('min-w-0');
  });
});
