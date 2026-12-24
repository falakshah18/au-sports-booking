import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Quota, Sport } from '@/lib/api/types';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import { bookingRules } from './bookingRules';
import ProfilePage from './ProfilePage';

const SPORTS: Sport[] = [
  {
    id: 1,
    name: 'Badminton',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
    venues: [
      { id: 1, sport_id: 1, name: 'Court 1', capacity: 1, is_active: true },
      { id: 2, sport_id: 1, name: 'Court 2', capacity: 1, is_active: true },
    ],
  },
  {
    id: 3,
    name: 'Lawn tennis',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: 90,
    venues: [{ id: 7, sport_id: 3, name: 'Court 1', capacity: 1, is_active: true }],
  },
];

const quota = (limits: number[]): Quota => ({
  date: '2026-12-11',
  quota_scope: 'per_sport',
  sports: limits.map((limit, i) => ({
    sport_id: SPORTS[i].id,
    sport_name: SPORTS[i].name,
    used: 0,
    limit,
    remaining: limit,
  })),
  venues: [],
  max_courts_per_day: null,
  courts_used: 0,
});

const ME = makeMe({
  full_name: 'Aarav Patel',
  email: 'aarav.patel@ahduni.edu.in',
  verified_until: '2027-06-30',
  settings: {
    ...makeMe().settings,
    slot_duration_mins: 45,
    self_cancel_cutoff_mins: 20,
  },
});

describe('ProfilePage (S12)', () => {
  it('shows the ID check and the rules from the live settings', async () => {
    const user = userEvent.setup();
    const signOut = vi.fn(() => Promise.resolve());
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.quota.byDate(), quota([2, 2]));
    queryClient.setQueryData(queryKeys.sports, SPORTS);
    renderRoutes([{ path: '/profile', element: <ProfilePage /> }], {
      initialPath: '/profile',
      session: makeSession(ME, { signOut }),
      queryClient,
    });

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Profile');
    expect(screen.getByRole('heading', { level: 2, name: 'Aarav Patel' })).toBeInTheDocument();
    expect(screen.getByText('aarav.patel@ahduni.edu.in')).toBeInTheDocument();
    expect(screen.getByText('AP')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Approved')).toHaveClass('text-green');
    expect(screen.getByText('30 June 2027')).toBeInTheDocument();
    // The programme and admission year are no longer collected.
    expect(screen.queryByText(/joined \d{4}|BTech|programme/i)).not.toBeInTheDocument();
    // ADR-012: the same 6-month renewal for everyone, not the end of the programme.
    expect(
      screen.getByText(
        "Everyone renews their ID check every 6 months. We'll email you a reminder before yours ends.",
      ),
    ).toBeInTheDocument();

    // The detail rows (SPEC §4.9): label and value.
    const rows = Object.fromEntries(
      [...screen.getByLabelText('Your details').querySelectorAll('dt')].map((dt) => [
        dt.textContent,
        dt.nextElementSibling?.textContent,
      ]),
    );
    // 21 Dec 2026: the "Bookings" and "Signed in" rows are gone (the rules list says it all).
    expect(Object.keys(rows)).toEqual(['ID check', 'Terms']);
    expect(rows['Terms']).toBe('Agreed on 1 August 2026');

    // Help: the University Centre Help Desk and the Sports Office (Sports Handbook 2026-27).
    const help = screen.getByRole('heading', { level: 2, name: 'Need a hand?' }).parentElement!;
    expect(help).toHaveTextContent(
      'Ask about a court, a closure or your ID check at the University Centre Help Desk, 079 6191 1001, or email sports@ahduni.edu.in.',
    );
    expect(within(help).getByRole('link', { name: '079 6191 1001' })).toHaveAttribute(
      'href',
      'tel:+917961911001',
    );
    expect(within(help).getByRole('link', { name: 'sports@ahduni.edu.in' })).toHaveAttribute(
      'href',
      'mailto:sports@ahduni.edu.in',
    );
    // The app's full name, never "AU".
    expect(screen.getByText('Ahmedabad University Sports Booking')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\bAU\b/);
    expect(screen.getByRole('link', { name: 'How we use your data' })).toHaveAttribute(
      'href',
      '/privacy',
    );

    const rules = within(screen.getByRole('region', { name: 'How booking works' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(rules).toEqual([
      'Up to 2 bookings a day for each sport',
      'Each booking is 45 minutes (Lawn tennis: 90 minutes)',
      'Cancel free up to 20 min before',
      'You book the whole court for your group, then invite your friends',
      'Open 8:00 AM – 9:00 PM, book for today only',
    ]);

    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledOnce();
  });
});

describe('ProfilePage — renewal period from GET /me (ADR-012)', () => {
  function renderWithPeriod(months: unknown, verifiedUntil: string | null = '2027-06-30') {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.quota.byDate(), quota([2, 2]));
    queryClient.setQueryData(queryKeys.sports, SPORTS);
    const me = makeMe({
      verified_until: verifiedUntil,
      settings: { ...makeMe().settings, verification_validity_months: months as number },
    });
    return renderRoutes([{ path: '/profile', element: <ProfilePage /> }], {
      initialPath: '/profile',
      session: makeSession(me),
      queryClient,
    });
  }
  const card = () => within(screen.getByLabelText('Your details'));

  it.each([
    [12, 'every 12 months'],
    [1, 'every 1 month'],
    [60, 'every 60 months'],
  ])('follows Booking rules: %s -> "%s"', (months, words) => {
    renderWithPeriod(months);
    expect(
      card().getByText(
        `Everyone renews their ID check ${words}. We'll email you a reminder before yours ends.`,
      ),
    ).toBeInTheDocument();
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['0', 0],
    ['61', 61],
    ['a float', 6.5],
    ['a string', '12'],
    ['huge', 1e12],
  ])('says 6 months when the period is %s', (_label, months) => {
    renderWithPeriod(months);
    expect(card().getByText(/Everyone renews their ID check every 6 months\./)).toBeInTheDocument();
  });

  it('leaves out the reminder when there is no end date', () => {
    renderWithPeriod(3, null);
    expect(card().getByText('Everyone renews their ID check every 3 months.')).toBeInTheDocument();
    expect(card().queryByText(/reminder/)).not.toBeInTheDocument();
  });
});

describe('bookingRules', () => {
  it('follows the switches and limits instead of fixed numbers', () => {
    const settings = {
      ...ME.settings,
      enable_self_cancellation: false,
      max_courts_per_day: 2,
      advance_booking_days: 3,
      quota_scope: 'per_court' as const,
    };
    const texts = bookingRules({ settings, quota: quota([1, 3]) }).map((rule) => rule.text);
    expect(texts).toEqual([
      'Bookings a day on each court: Badminton 1, Lawn tennis 3',
      'Up to 2 different courts a day',
      'Each booking is 45 minutes',
      'To cancel a booking, ask the sports office',
      'You book the whole court for your group, then invite your friends',
      'Open 8:00 AM – 9:00 PM, book up to 3 days ahead',
    ]);
  });
});

describe('ProfilePage — the rules and regulations (#86)', () => {
  it('links to the rules the student agreed to (/terms, the same text as the gate)', () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.quota.byDate(), quota([2, 2]));
    queryClient.setQueryData(queryKeys.sports, SPORTS);
    renderRoutes([{ path: '/profile', element: <ProfilePage /> }], {
      initialPath: '/profile',
      session: makeSession(ME),
      queryClient,
    });

    expect(screen.getByRole('link', { name: 'Terms and conditions' })).toHaveAttribute(
      'href',
      '/terms',
    );
  });
});

describe('ProfilePage — ID check and terms rows', () => {
  function renderMe(me: ReturnType<typeof makeMe>) {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.quota.byDate(), quota([2, 2]));
    queryClient.setQueryData(queryKeys.sports, SPORTS);
    renderRoutes([{ path: '/profile', element: <ProfilePage /> }], {
      initialPath: '/profile',
      session: makeSession(me),
      queryClient,
    });
  }

  it.each([
    ['PENDING', 'Waiting for a check', 'text-amber'],
    ['EXPIRED', 'Ended', 'text-danger'],
    ['REVOKED', 'Not approved', 'text-danger'],
  ] as const)('writes the %s status in words', (status, words, tone) => {
    renderMe(makeMe({ verification_status: status }));
    expect(screen.getByText(words)).toHaveClass(tone);
    expect(screen.queryByText('Approved')).not.toBeInTheDocument();
  });

  it('says "Not agreed yet" before the first acceptance and leaves the row out without terms', () => {
    const me = makeMe();
    renderMe({ ...me, terms: { ...me.terms!, accepted_at: null, accepted_version: null } });
    expect(screen.getByText('Not agreed yet')).toBeInTheDocument();
  });

  it('has no Terms row when the account has no terms', () => {
    renderMe({ ...makeMe(), terms: null });
    expect(screen.queryByText('Terms', { selector: 'dt' })).not.toBeInTheDocument();
  });
});

describe('ProfilePage — card layout (AU Native, 21 Dec 2026)', () => {
  it('puts who you are, your details, the rules, help and the links on white cards', () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.quota.byDate(), quota([2, 2]));
    queryClient.setQueryData(queryKeys.sports, SPORTS);
    renderRoutes([{ path: '/profile', element: <ProfilePage /> }], {
      initialPath: '/profile',
      session: makeSession(ME),
      queryClient,
    });
    const card = (element: HTMLElement) => element.closest<HTMLElement>('.bg-white');
    const cards = [
      card(screen.getByRole('heading', { level: 2, name: 'Aarav Patel' })),
      screen.getByLabelText('Your details'),
      within(screen.getByRole('region', { name: 'How booking works' })).getByRole('list'),
      card(screen.getByRole('heading', { level: 2, name: 'Need a hand?' })),
      card(screen.getByRole('link', { name: 'Terms and conditions' })),
    ];
    for (const element of cards) {
      expect(element).toHaveClass('rounded-au', 'border', 'border-line', 'bg-white');
    }
    // Five different cards, in that order.
    expect(new Set(cards).size).toBe(5);
    // Sign out sits on the links card, last.
    const links = cards[4]!;
    expect(within(links).getAllByRole('listitem').at(-1)).toHaveTextContent('Sign out');
  });
});

/*
 * Raters, 22 Dec 2026: a long name broke in the middle of a word, the title moved sideways between
 * My bookings and Profile, and the phone and email links were 18-21px tall.
 */
describe('ProfilePage — small screens and links', () => {
  function renderProfile() {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.quota.byDate(), quota([2, 2]));
    queryClient.setQueryData(queryKeys.sports, SPORTS);
    renderRoutes([{ path: '/profile', element: <ProfilePage /> }], {
      initialPath: '/profile',
      session: makeSession(ME),
      queryClient,
    });
  }

  it('breaks a long name between words, not anywhere', () => {
    renderProfile();
    const name = screen.getByRole('heading', { level: 2, name: 'Aarav Patel' });
    expect(name).toHaveClass('break-words');
    expect(name).not.toHaveClass('wrap-anywhere');
  });

  it('uses the same column as My bookings (max-w-2xl, from the left on a desktop)', () => {
    renderProfile();
    const column = screen.getByRole('heading', { level: 1, name: 'Profile' }).parentElement;
    expect(column).toHaveClass('mx-auto', 'max-w-2xl', 'lg:mx-0');
  });

  it('makes the phone and email links at least 24px tall', () => {
    renderProfile();
    for (const link of screen
      .getAllByRole('link')
      .filter((a) => /^(tel|mailto):/.test(a.getAttribute('href') ?? ''))) {
      expect(link).toHaveClass('inline-flex', 'min-h-6');
    }
  });
});
