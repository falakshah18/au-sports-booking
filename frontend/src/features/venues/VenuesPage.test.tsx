import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import VenuesPage from './VenuesPage';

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
  return renderWithProviders(<VenuesPage />, { session: makeSession(me) });
}

/** Future CONFIRMED bookings on a court — what closing it auto-cancels. */
function upcomingOn(venueId: number) {
  const now = mockNow().getTime();
  return db.bookings.filter(
    (b) => b.venue_id === venueId && b.status === 'CONFIRMED' && Date.parse(b.end_time) > now,
  );
}

describe('VenuesPage — Courts & spots', () => {
  it('asks before closing a court, naming how many bookings it cancels', async () => {
    const user = userEvent.setup();
    renderPage();
    const count = upcomingOn(3).length;
    expect(count).toBeGreaterThan(1);

    await user.click(
      await screen.findByRole('switch', { name: 'Badminton Court 3 open for bookings' }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: 'Close Badminton Court 3?' });
    expect(
      await within(dialog).findByText(
        `Closing Badminton Court 3 cancels ${count} bookings and emails those students.`,
      ),
    ).toBeInTheDocument();
    // The preview saved nothing.
    expect(db.venues.find((v) => v.id === 3)?.is_active).toBe(true);

    await user.type(within(dialog).getByLabelText(/Note for staff/), 'Net repair');
    await user.click(
      within(dialog).getByRole('button', { name: `Close court & cancel ${count} bookings` }),
    );
    expect(await screen.findByText(/Badminton Court 3 is closed/)).toBeInTheDocument();
    expect(db.venues.find((v) => v.id === 3)).toMatchObject({
      is_active: false,
      maintenance_note: 'Net repair',
    });
    expect(upcomingOn(3)).toHaveLength(0);
  });

  it('says "Close court" when nobody is booked', async () => {
    const user = userEvent.setup();
    db.bookings = db.bookings.filter((b) => b.venue_id !== 6);
    renderPage();
    await user.click(
      await screen.findByRole('switch', { name: 'Table tennis Table 2 open for bookings' }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: 'Close Table tennis Table 2?' });
    expect(await within(dialog).findByRole('button', { name: 'Close court' })).toBeInTheDocument();
  });

  it('keeps capacity changes until "Save changes"', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', {
        name: 'Increase Players per time slot on Badminton Court 2',
      }),
    );
    const bar = screen.getByRole('region', { name: 'Unsaved changes' });
    expect(bar).toHaveTextContent('You changed 1 court');
    expect(db.venues.find((v) => v.id === 2)?.capacity).toBe(4);
    await user.click(within(bar).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Saved. New bookings use the new numbers/)).toBeInTheDocument();
    expect(db.venues.find((v) => v.id === 2)?.capacity).toBe(5);
  });
});
