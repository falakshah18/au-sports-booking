import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClashSummary } from '@/features/blocks/ClashSummary';
import TodayPage from '@/features/today/TodayPage';
import type { AffectedBooking, BlockPreview } from '@/lib/api/types';
import { istDateTime } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { db, logAudit, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId, type PersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';

/*
 * Open item 35 (19 Dec 2026): a Super admin's or Admin's own booking shows "Staff", in words,
 * wherever staff see bookings: the Today grid, game cards, booking details and cancel sheet,
 * History, and the block clash list. Open item 36: Numbers names how many were staff. Mock clock
 * 2:20 PM IST; Badminton Court 1 is booked at 2 PM (now).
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

function renderToday(persona: PersonaId) {
  setPersonaId(persona);
  const me = toMe(findUser(PERSONAS.find((p) => p.id === persona)!.userId!)!);
  const user = userEvent.setup();
  renderRoutes([{ path: '/admin/today', element: <TodayPage /> }], {
    initialPath: '/admin/today',
    session: makeSession(me),
    queryClient: createTestQueryClient(),
  });
  return user;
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

describe('Today (open item 35)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each<PersonaId>(['admin', 'super_admin'])(
    'the grid cell, booking details and cancel sheet say Staff (%s)',
    async (persona) => {
      setViewport(1440);
      court1AtTwoIsPoojas();
      const user = renderToday(persona);
      const cell = await screen.findByRole('button', {
        name: 'Badminton Court 1, 2 PM (now): Pooja D. Staff, booked by Pooja Desai (staff)',
      });
      expect(cell).toHaveTextContent(/^Pooja D\. Staff$/);
      // A student's booking next to it has no mark.
      const studentCell = screen.getByRole('button', {
        name: /^Badminton Court 1, 3 PM: .+, booked by/,
      });
      expect(studentCell).not.toHaveTextContent(/Staff/);
      expect(studentCell.getAttribute('aria-label')).not.toMatch(/staff/i);

      await user.click(cell);
      const panel = screen.getByRole('region', { name: 'Badminton · Court 1' });
      expect(within(panel).getByText('Pooja Desai')).toBeInTheDocument();
      expect(within(panel).getByText('Staff')).toBeVisible();

      await user.click(within(panel).getByRole('button', { name: 'Cancel this booking…' }));
      const sheet = screen.getByRole('alertdialog', { name: "Cancel Pooja's booking?" });
      expect(sheet).toHaveAccessibleDescription(/A staff booking\. Pooja Desai gets an email/);
    },
  );

  it("a student's booking details have no Staff mark", async () => {
    setViewport(1440);
    const user = renderToday('admin');
    await user.click(
      await screen.findByRole('button', {
        name: /^Badminton Court 1, 2 PM \(now\): .+, booked by/,
      }),
    );
    const panel = screen.getByRole('region', { name: 'Badminton · Court 1' });
    expect(within(panel).queryByText('Staff')).not.toBeInTheDocument();
  });

  it('the phone game card and its sheet say Staff', async () => {
    court1AtTwoIsPoojas();
    const user = renderToday('admin');
    await screen.findByRole('radio', { name: /Now · 2 PM/ });
    const card = screen.getByText('Badminton · Court 1').closest('button')!;
    expect(card).toHaveTextContent('Booked by Pooja Desai Staff');
    await user.click(card);
    const sheet = screen.getByRole('dialog', { name: 'Badminton · Court 1' });
    expect(within(sheet).getByText('Staff')).toBeInTheDocument();
  });
});

describe('History (open items 35 and 36)', () => {
  /** History as `persona`, searched for Pooja (her booking is yesterday, past the first page). */
  async function poojaRows(persona: PersonaId) {
    const { user } = renderApp('/admin/history', { persona });
    const table = await screen.findByRole('table', { name: /^Bookings this week/ });
    // Students' rows on the first page carry no mark.
    const first = within(table).getAllByRole('row').slice(1);
    expect(first.length).toBeGreaterThan(0);
    for (const row of first) {
      if (!within(row).queryByText(/^Pooja Desai/)) {
        expect(within(row).queryByText('Staff')).not.toBeInTheDocument();
      }
    }
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'Pooja');
    await waitFor(() =>
      expect(
        within(screen.getByRole('table', { name: /^Bookings this week/ })).getAllByRole('row'),
      ).toHaveLength(2),
    );
    return within(screen.getByRole('table', { name: /^Bookings this week/ }))
      .getAllByRole('row')
      .slice(1);
  }

  it("marks Pooja's own booking Staff, and no student's", async () => {
    const [row] = await poojaRows('admin');
    expect(row).toHaveTextContent(/^.*Pooja Desai/);
    expect(within(row).getByText('Staff')).toBeVisible();
  });

  it('a staff self-cancel reads "Cancelled by staff member", not "by student"', async () => {
    db.bookings.find((b) => b.id === 'b-pooja-staff')!.status = 'CANCELLED_BY_USER';
    const [row] = await poojaRows('super_admin');
    expect(within(row).getByText('Cancelled by staff member')).toBeInTheDocument();
    expect(within(row).queryByText('Cancelled by student')).not.toBeInTheDocument();
  });

  it('Numbers keeps staff in the counts and names how many were staff', async () => {
    renderApp('/admin/history', { persona: 'admin' });
    await waitFor(() =>
      expect(
        screen.getByText(/bookings in all, 1 of them by staff; the busiest month/),
      ).toBeVisible(),
    );
  });
});

describe('block clash list (open item 35)', () => {
  const booking = (over: Partial<AffectedBooking>): AffectedBooking => ({
    booking_id: 'b1',
    user_id: 'u1',
    student_name: 'Ananya Rao',
    student_short_name: 'Ananya R.',
    booked_by_staff: false,
    venue_id: 1,
    venue_name: 'Court 1',
    sport_name: 'Badminton',
    start_time: '2026-12-11T16:00:00+05:30',
    end_time: '2026-12-11T17:00:00+05:30',
    ...over,
  });
  const preview: BlockPreview = {
    block_conflicts: [],
    dates: ['2026-12-11'],
    blocks_count: 1,
    affected_bookings_count: 2,
    affected_students_count: 2,
    affected_dates: ['2026-12-11'],
    bookings: [
      booking({}),
      booking({
        booking_id: 'b2',
        user_id: 'u2',
        student_name: 'Ravi Kumar',
        booked_by_staff: true,
      }),
    ],
    bookings_truncated: false,
    can_create: true,
  };

  it('"See who" marks the staff booking', async () => {
    const user = userEvent.setup();
    render(
      <ClashSummary
        preview={preview}
        loading={false}
        error={null}
        idle={false}
        variant="panel"
        venueName={() => 'Badminton · Court 1'}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'See who' }));
    const items = screen.getAllByRole('listitem');
    expect(items[0]).not.toHaveTextContent('Staff');
    expect(items[1]).toHaveTextContent(/Ravi Kumar\s*Staff/);
  });

  it('the phone wizard line says (staff) in words', () => {
    render(
      <ClashSummary
        preview={preview}
        loading={false}
        error={null}
        idle={false}
        variant="wizard"
        venueName={() => 'Badminton · Court 1'}
      />,
    );
    expect(screen.getByText('Ananya R. and Ravi K. (staff)')).toBeInTheDocument();
    expect(screen.queryByText(/Ananya R\. \(staff\)/)).not.toBeInTheDocument();
  });
});
