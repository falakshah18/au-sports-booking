import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import BlocksPage from './BlocksPage';

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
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
  it('names the outcome on the button from the clash check', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });

    // Default time is today 4–5 PM (mock clock 2:20 PM). Tennis Court 1 is empty then.
    await user.click(await within(panel).findByRole('button', { name: 'Tennis Court 1' }));
    expect(
      await within(panel).findByText('No one has booked these times', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Block court' })).toBeInTheDocument();

    // Badminton Court 3 has 4 players booked at 4 PM.
    await user.click(within(panel).getByRole('button', { name: 'Badminton Court 3' }));
    const button = await within(panel).findByRole(
      'button',
      { name: 'Block & cancel 4 bookings' },
      { timeout: 3000 },
    );
    expect(within(panel).getByText('4 students have booked these times')).toBeInTheDocument();

    // Saving needs the reason students will see.
    await user.click(button);
    expect(within(panel).getByText('Write the reason students will see.')).toBeInTheDocument();
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Team training',
    );
    await user.click(within(panel).getByRole('button', { name: 'Block & cancel 4 bookings' }));
    expect(
      await screen.findByText('Courts blocked. 4 students get an email with your reason.'),
    ).toBeInTheDocument();
  });

  it('shows an overlapping block refusal plainly', async () => {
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
    await user.click(
      await within(panel).findByRole(
        'button',
        { name: /^Block (court|& cancel)/ },
        { timeout: 3000 },
      ),
    );
    expect(await within(panel).findByText(/already has a block/)).toBeInTheDocument();
    expect(within(panel).getByText("The block wasn't saved")).toBeInTheDocument();
  });
});
