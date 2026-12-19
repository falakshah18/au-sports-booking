import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me } from '@/lib/api/types';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import PendingPage from './PendingPage';
import RejectedPage from './RejectedPage';
import ReverifyPage from './ReverifyPage';
import { formatSentAt } from './sentAt';

function renderAt(path: string, element: React.ReactNode, me: Me) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(queryKeys.me, me);
  return renderRoutes([{ path, element }], {
    initialPath: path,
    session: makeSession(me),
    queryClient,
  });
}

describe('RejectedPage (S11)', () => {
  it("quotes the sports office's reason and leads back to the photos step", () => {
    renderAt(
      '/rejected',
      <RejectedPage />,
      makeMe({
        verification_status: 'REVOKED',
        rejection: {
          reason_code: 'PHOTO_UNCLEAR',
          message:
            "The back photo is blurry — we can't read your batch year. Please retake it in good light.",
          rejected_at: '2026-12-10T16:40:00+05:30',
          allow_reupload: true,
        },
      }),
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Please send your ID photos again' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Message from the sports office' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "“The back photo is blurry — we can't read your batch year. Please retake it in good light.”",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Fit all 4 corners in the frame')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Send new photos' })).toHaveAttribute(
      'href',
      '/onboarding/photos',
    );
  });

  it('still explains what to do when no reason was given', () => {
    renderAt(
      '/rejected',
      <RejectedPage />,
      makeMe({
        verification_status: 'REVOKED',
        rejection: { reason_code: 'OTHER', message: '', rejected_at: null, allow_reupload: true },
      }),
    );
    expect(
      screen.getByText("We couldn't accept your ID card photos. Please take them again."),
    ).toBeInTheDocument();
  });
});

describe('ReverifyPage (S13)', () => {
  it('shows when access ended and starts the pre-filled re-check', () => {
    renderAt(
      '/reverify',
      <ReverifyPage />,
      makeMe({ verification_status: 'EXPIRED', verified_until: '2027-06-30' }),
    );
    expect(screen.getByText('30 June 2027')).toBeInTheDocument();
    expect(
      screen.getByText(
        /Everyone renews their ID check every 6 months, so courts stay for current AU students\./,
      ),
    ).toBeInTheDocument();
    // 13 Dec 2026: the sports office hasn't committed to 1 working day.
    expect(screen.getByText('Staff approve, usually within a few days')).toBeInTheDocument();
    expect(screen.queryByText(/working day/)).not.toBeInTheDocument();
    // The cancelled count isn't on /me yet (or is 0): no claim about cancelled bookings.
    expect(screen.queryByText(/were cancelled/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Re-check my ID' })).toHaveAttribute(
      'href',
      '/onboarding/photos',
    );
  });
});

describe('ReverifyPage rules gate (ADR-014, 18 Dec 2026)', () => {
  it('asks an expired student to agree to the rules first, before new photos', () => {
    renderAt(
      '/reverify',
      <ReverifyPage />,
      makeMe({
        verification_status: 'EXPIRED',
        verified_until: '2026-12-10',
        terms: {
          current_version: '2026-12-18',
          accepted_version: '2026-12-18',
          accepted_at: '2026-06-10T10:00:00+05:30',
          must_accept: true,
        },
      }),
    );
    expect(screen.getByText('Agree to the rules to renew')).toBeInTheDocument();
    // Staff renewing at the desk take the agreement on file (19 Dec 2026): not a step for them.
    expect(screen.queryByText(/renew you at the desk/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Read and agree' })).toHaveAttribute('href', '/terms');
    expect(screen.getByText('Read and accept the terms')).toBeInTheDocument();
  });

  it('shows no rules banner once they agreed', () => {
    renderAt(
      '/reverify',
      <ReverifyPage />,
      makeMe({ verification_status: 'EXPIRED', verified_until: '2026-12-10' }),
    );
    expect(screen.queryByText('Agree to the rules to renew')).not.toBeInTheDocument();
  });
});

describe('ReverifyPage renewal period (ADR-012, from GET /me settings)', () => {
  function renderWithPeriod(months: unknown) {
    const base = makeMe();
    return renderAt(
      '/reverify',
      <ReverifyPage />,
      makeMe({
        verification_status: 'EXPIRED',
        verified_until: '2027-06-30',
        settings: { ...base.settings, verification_validity_months: months as number },
      }),
    );
  }

  it.each([
    [3, 'every 3 months'],
    [1, 'every 1 month'],
  ])('says the configured period: %s -> "%s"', (months, words) => {
    renderWithPeriod(months);
    expect(
      screen.getByText(
        new RegExp(
          `Everyone renews their ID check ${words}, so courts stay for current AU students`,
        ),
      ),
    ).toBeInTheDocument();
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['0', 0],
    ['61', 61],
    ['a float', 2.5],
    ['a string', '3'],
  ])('falls back to 6 months when the period is %s', (_label, months) => {
    renderWithPeriod(months);
    expect(screen.getByText(/Everyone renews their ID check every 6 months,/)).toBeInTheDocument();
  });
});

describe('ReverifyPage cancelled bookings', () => {
  it('uses expired_on and names cancelled bookings only when there are some', () => {
    const base = { verification_status: 'EXPIRED' as const, verified_until: '2027-06-30' };
    const { unmount } = renderAt(
      '/reverify',
      <ReverifyPage />,
      makeMe({ ...base, expired_on: '2027-07-01', cancelled_after_expiry_count: 2 }),
    );
    expect(screen.getByText('1 July 2027')).toBeInTheDocument();
    expect(screen.getByText(/Bookings after 1 July were cancelled\./)).toBeInTheDocument();
    unmount();
    renderAt(
      '/reverify',
      <ReverifyPage />,
      makeMe({ ...base, expired_on: '2027-07-01', cancelled_after_expiry_count: 0 }),
    );
    expect(screen.queryByText(/were cancelled/)).not.toBeInTheDocument();
  });
});

describe('PendingPage (S04)', () => {
  it('shows the timeline and who we will email', () => {
    renderAt(
      '/pending',
      <PendingPage />,
      makeMe({
        email: 'aarav.patel@ahduni.edu.in',
        verification_status: 'PENDING',
        id_card_uploaded_at: '2026-12-11T10:42:00+05:30',
      }),
    );
    expect(screen.getByRole('heading', { level: 1, name: "We're checking your ID" })).toBeVisible();
    const steps = screen.getAllByRole('listitem');
    expect(steps.map((step) => step.textContent)).toEqual([
      expect.stringContaining('Sent (Done)'),
      expect.stringContaining(
        'Sports office checks your ID (In progress)Usually within a few days',
      ),
      expect.stringContaining("You can book courts (Not yet)We'll email you"),
    ]);
    expect(steps[1]).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('aarav.patel@ahduni.edu.in')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Change my photos' })).toHaveAttribute(
      'href',
      '/onboarding/photos',
    );
  });

  it('asks a waiting student only to agree when the terms changed since they sent (#86)', () => {
    renderAt(
      '/pending',
      <PendingPage />,
      makeMe({
        verification_status: 'PENDING',
        terms: {
          current_version: '2027-01-05',
          accepted_version: '2026-12-14',
          accepted_at: '2026-12-11T10:42:00+05:30',
          must_accept: true,
        },
      }),
    );
    expect(screen.getByText('The terms and conditions have changed')).toBeInTheDocument();
    expect(
      screen.getByText(
        "Agree to the new version before your first booking. You keep your place in the queue and don't need to send your photos again.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Agree to the new terms' })).toHaveAttribute(
      'href',
      '/terms',
    );
  });

  it('shows no terms message to a waiting student who agreed to the current version', () => {
    renderAt('/pending', <PendingPage />, makeMe({ verification_status: 'PENDING' }));
    expect(screen.queryByText('The terms and conditions have changed')).not.toBeInTheDocument();
  });

  it('formats when the photos were sent', () => {
    const now = new Date('2026-12-11T15:00:00+05:30');
    expect(formatSentAt('2026-12-11T10:42:00+05:30', now)).toBe('Today, 10:42 AM');
    expect(formatSentAt('2026-12-10T16:10:00+05:30', now)).toBe('Yesterday, 4:10 PM');
    expect(formatSentAt('2026-12-08T09:00:00+05:30', now)).toBe('Tue 8 Dec, 9:00 AM');
  });
});
