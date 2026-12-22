import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/lib/api/types';
import { istDateTime } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, logAudit, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId, type PersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';
import TodayPage from './TodayPage';

/*
 * Today's booking panel (desktop) and sheet (phone) show the booker's ID card, front and back,
 * under the email (owner, 22 Dec 2026), so staff at the court can check the student in front of
 * them is the one who booked. Only for staff who may see ID photos (`review_ids`), never for a
 * staff member's own booking (they have no ID photos). Mock clock 2:20 PM; Badminton Court 1 is
 * booked at 2 PM (now) and 3 PM.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function setViewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function renderToday(persona: PersonaId, meOverrides: Partial<Me> = {}) {
  setPersonaId(persona);
  const me = {
    ...toMe(findUser(PERSONAS.find((p) => p.id === persona)!.userId!)!),
    ...meOverrides,
  };
  const user = userEvent.setup();
  renderRoutes([{ path: '/admin/today', element: <TodayPage /> }], {
    initialPath: '/admin/today',
    session: makeSession(me),
    queryClient: createTestQueryClient(),
  });
  return user;
}

/** Court 1's CONFIRMED booking at `hhmm` today, given to "Aisha Verma" (an approved student). */
function court1BookedByAisha(hhmm: string) {
  const start = Date.parse(istDateTime(mockToday(), hhmm));
  const booking = db.bookings.find(
    (b) => b.venue_id === 1 && Date.parse(b.start_time) === start && b.status === 'CONFIRMED',
  )!;
  for (const u of db.users) if (u.full_name === 'Aisha Verma') u.full_name = 'Seeded Student';
  db.users.push({
    ...findUser(booking.user_id)!,
    id: 'u-aisha',
    full_name: 'Aisha Verma',
    email: 'aisha.verma@ahduni.edu.in',
  });
  booking.user_id = 'u-aisha';
  return booking;
}

/** Court 1's 2 PM booking becomes Pooja's (Admin) own booking, as the API records it. */
function court1AtTwoIsPoojas() {
  const start = Date.parse(istDateTime(mockToday(), '14:00'));
  const booking = db.bookings.find(
    (b) => b.venue_id === 1 && Date.parse(b.start_time) === start && b.status === 'CONFIRMED',
  )!;
  booking.user_id = 'u-pooja';
  logAudit({
    actor_id: 'u-pooja',
    actor_name: 'Pooja Desai',
    actor_email: 'pooja.desai@ahduni.edu.in',
    actor_role: 'admin',
    action_type: 'BOOKING_STAFF_SELF_CREATED',
    target_type: 'booking',
    target_id: booking.id,
    target_label: 'Badminton Court 1',
    details: { after: { status: 'CONFIRMED', spot_no: 1 } },
    summary: 'Pooja Desai booked Badminton Court 1 for themselves',
  });
  return booking;
}

async function openDesktopPanel(user: ReturnType<typeof userEvent.setup>, cell: RegExp) {
  await user.click(await screen.findByRole('button', { name: cell }));
  return screen.getByRole('region', { name: 'Badminton · Court 1' });
}

const NOW_CELL = /^Badminton Court 1, 2 PM \(now\): .+, booked by/;

describe("Today: the booker's ID card on the desktop panel", () => {
  it.each<PersonaId>(['admin', 'super_admin'])(
    'shows the front and back under the email, side by side (%s)',
    async (persona) => {
      setViewport(1440);
      court1BookedByAisha('14:00');
      const user = renderToday(persona);
      const panel = await openDesktopPanel(user, NOW_CELL);

      const email = within(panel).getByText('aisha.verma@ahduni.edu.in');
      const label = within(panel).getByText('ID card');
      const front = within(panel).getByAltText("Front of Aisha Verma's ID card");
      const back = within(panel).getByAltText("Back of Aisha Verma's ID card");
      // Below the email, in the order front then back.
      expect(email.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(label.compareDocumentPosition(front) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(front.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(front.getAttribute('src')).toMatch(/\/admin\/users\/u-aisha\/id-card\/front$/);
      expect(back.getAttribute('src')).toMatch(/\/admin\/users\/u-aisha\/id-card\/back$/);
      expect(front.closest('figure')?.parentElement).toHaveClass('grid-cols-2');
      // Portrait frames, as on the upload step and in ID checks.
      expect(front.closest('figure')?.firstElementChild).toHaveClass('aspect-[54/85.6]');
    },
  );

  it('the photos the panel asks for are served to staff for an approved student', async () => {
    setViewport(1440);
    court1BookedByAisha('14:00');
    const user = renderToday('admin');
    const panel = await openDesktopPanel(user, NOW_CELL);
    for (const side of ['front', 'back']) {
      const src = within(panel)
        .getByAltText(new RegExp(`^${side === 'front' ? 'Front' : 'Back'} of Aisha`))
        .getAttribute('src')!;
      const response = await fetch(src);
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('image/svg+xml');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
    }
  });

  it('Zoom opens the big view of that side, named for the student, and closes back to the panel', async () => {
    setViewport(1440);
    court1BookedByAisha('14:00');
    const user = renderToday('super_admin');
    const panel = await openDesktopPanel(user, NOW_CELL);
    const zoomBack = within(panel).getByRole('button', {
      name: "Zoom: Back of Aisha Verma's ID card",
    });
    await user.click(zoomBack);
    const sheet = await screen.findByRole('dialog', { name: "Aisha Verma's ID card" });
    expect(sheet).toHaveAccessibleDescription('aisha.verma@ahduni.edu.in');
    expect(within(sheet).getByRole('radio', { name: 'Back' })).toBeChecked();
    await user.click(within(sheet).getByRole('radio', { name: 'Front' }));
    expect(within(sheet).getByAltText("Front of Aisha Verma's ID card")).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: "Aisha Verma's ID card" })).toBeNull(),
    );
    expect(screen.getByRole('region', { name: 'Badminton · Court 1' })).toBeInTheDocument();
    expect(zoomBack).toHaveFocus();
  });

  it("is not shown for a staff member's own booking (no ID photos on file)", async () => {
    setViewport(1440);
    court1AtTwoIsPoojas();
    const user = renderToday('admin');
    const panel = await openDesktopPanel(user, NOW_CELL);
    expect(within(panel).getByText('Pooja Desai')).toBeInTheDocument();
    expect(within(panel).queryByText('ID card')).not.toBeInTheDocument();
    expect(within(panel).queryByRole('img')).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /^Zoom/ })).not.toBeInTheDocument();
  });

  it('is not shown to staff whose server permissions leave out review_ids', async () => {
    setViewport(1440);
    court1BookedByAisha('14:00');
    const user = renderToday('admin', {
      permissions: ['view_dashboard', 'view_bookings', 'manage_bookings', 'view_history'],
    });
    const panel = await openDesktopPanel(user, NOW_CELL);
    expect(within(panel).getByText('Aisha Verma')).toBeInTheDocument();
    expect(within(panel).queryByText('ID card')).not.toBeInTheDocument();
    expect(within(panel).queryByAltText(/ID card/)).not.toBeInTheDocument();
    // Cancelling is a separate permission and stays.
    expect(within(panel).getByRole('button', { name: 'Cancel this booking…' })).toBeVisible();
  });

  it('a free or closed court has no ID card', async () => {
    setViewport(1440);
    const user = renderToday('super_admin');
    let panel = await openDesktopPanel(user, /^Badminton Court 1, 4 PM: Free$/);
    expect(within(panel).queryByText('ID card')).not.toBeInTheDocument();
    panel = await openDesktopPanel(user, /^Badminton Court 1, 6 PM: Closed/);
    expect(within(panel).queryByText('ID card')).not.toBeInTheDocument();
  });

  it('a photo that fails to load says so and offers Try again, without closing the panel', async () => {
    setViewport(1440);
    court1BookedByAisha('14:00');
    const user = renderToday('admin');
    const panel = await openDesktopPanel(user, NOW_CELL);
    fireEvent.error(within(panel).getByAltText("Front of Aisha Verma's ID card"));
    expect(await within(panel).findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Badminton · Court 1' })).toBeInTheDocument();
  });
});

describe("Today: the booker's ID card on the phone sheet", () => {
  it('shows both sides in the sheet; Zoom opens over it and Escape closes only the zoom', async () => {
    court1BookedByAisha('14:00');
    const user = renderToday('admin');
    await screen.findByRole('radio', { name: /Now · 2 PM/ });
    await user.click(screen.getByText('Badminton · Court 1').closest('button')!);
    const sheet = screen.getByRole('dialog', { name: 'Badminton · Court 1' });
    expect(within(sheet).getByAltText("Front of Aisha Verma's ID card")).toBeInTheDocument();
    expect(within(sheet).getByAltText("Back of Aisha Verma's ID card")).toBeInTheDocument();
    // No Front/Back switch on the phone: both sides at once.
    expect(within(sheet).queryByRole('radio')).not.toBeInTheDocument();

    await user.click(
      within(sheet).getByRole('button', { name: "Zoom: Front of Aisha Verma's ID card" }),
    );
    expect(await screen.findByRole('dialog', { name: "Aisha Verma's ID card" })).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: "Aisha Verma's ID card" })).toBeNull(),
    );
    // The booking sheet underneath stays open.
    expect(screen.getByRole('dialog', { name: 'Badminton · Court 1' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Badminton · Court 1' })).toBeNull(),
    );
  });

  it("the phone sheet of a staff member's own booking has no ID card", async () => {
    court1AtTwoIsPoojas();
    const user = renderToday('super_admin');
    await screen.findByRole('radio', { name: /Now · 2 PM/ });
    await user.click(screen.getByText('Badminton · Court 1').closest('button')!);
    const sheet = screen.getByRole('dialog', { name: 'Badminton · Court 1' });
    expect(within(sheet).getByText('Pooja Desai')).toBeInTheDocument();
    expect(within(sheet).queryByText('ID card')).not.toBeInTheDocument();
  });
});
