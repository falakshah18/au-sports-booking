import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me } from '@/lib/api/types';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import PendingPage from './PendingPage';
import RejectedPage from './RejectedPage';
import ReverifyPage from './ReverifyPage';
import { SPORTS_OFFICE_EMAIL, SPORTS_OFFICE_PLACE } from './noticeCopy';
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

/** The label/value rows of the notice, as `{ label: value }`. */
function noticeRows(): Record<string, string> {
  return Object.fromEntries(
    [...document.querySelectorAll('article dl dt')].map((dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent ?? '',
    ]),
  );
}

/**
 * 21 Dec 2026: the three ID-check status pages share one formal notice (`Notice.tsx`): a white
 * sheet with an AU Red top rule, the Sports Office named above the title, label/value rows and a
 * staff quote. No hero icons, tinted boxes, timelines, numbered steps or sticky action bars.
 */
function expectFormalNotice(title: string) {
  const sheet = screen.getByRole('article');
  expect(sheet).toHaveClass('bg-white', 'border-t-au-red');
  expect(within(sheet).getByText('Ahmedabad University · Sports Office')).toBeInTheDocument();
  expect(within(sheet).getByRole('heading', { level: 1, name: title })).toHaveClass('font-display');
  // Gone: the timeline / numbered steps, the sticky action bar and any "AU" shorthand.
  expect(screen.queryByRole('list')).not.toBeInTheDocument();
  expect(document.querySelector('.fixed.bottom-0')).toBeNull(); // ActionBar (the toast region is fixed too)
  expect(document.body.textContent).not.toMatch(/\bAU\b/);
}

const rejectedMe = (overrides: Partial<NonNullable<Me['rejection']>> = {}) =>
  makeMe({
    verification_status: 'REVOKED',
    rejection: {
      reason_code: 'PHOTO_UNCLEAR',
      message:
        "The back photo is blurry — we can't read your batch year. Please retake it in good light.",
      rejected_at: '2026-12-10T16:40:00+05:30',
      allow_reupload: true,
      ...overrides,
    },
  });

describe('RejectedPage (S11)', () => {
  it("quotes the Sports Office's reason and leads back to the photos step", () => {
    renderAt('/rejected', <RejectedPage />, rejectedMe());

    expectFormalNotice('Please send your ID photos again');
    expect(
      screen.getByText("The Sports Office couldn't accept the photos you sent."),
    ).toBeInTheDocument();
    const quote = screen.getByRole('figure');
    expect(within(quote).getByText('Reason given')).toBeInTheDocument();
    expect(quote.querySelector('blockquote')).toHaveTextContent(
      "The back photo is blurry — we can't read your batch year. Please retake it in good light.",
    );
    expect(quote).toHaveClass('border-au-red');
    // The tips are one sentence now, not a list.
    expect(
      screen.getByText(
        'Before you retake them, fit all four corners in the frame, hold steady until the text is sharp, and avoid glare from lights or windows.',
      ),
    ).toBeInTheDocument();
    // The button sits inside the sheet.
    const send = screen.getByRole('link', { name: 'Send new photos' });
    expect(send).toHaveAttribute('href', '/onboarding/photos');
    expect(screen.getByRole('article')).toContainElement(send);
  });

  it.each([
    ['empty', ''],
    ['blank', '   \n '],
  ])('still explains what to do when the reason is %s, with no empty quote', (_label, message) => {
    renderAt('/rejected', <RejectedPage />, rejectedMe({ reason_code: 'OTHER', message }));
    expect(
      screen.getByText("The Sports Office couldn't accept the photos you sent."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('figure')).not.toBeInTheDocument();
    expect(screen.queryByText('Reason given')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Send new photos' })).toBeInTheDocument();
  });

  it('when new photos are not allowed, asks for a visit with Where, Bring and Email rows', () => {
    renderAt(
      '/rejected',
      <RejectedPage />,
      rejectedMe({ message: 'You have graduated.', allow_reupload: false }),
    );
    expectFormalNotice('Please visit the Sports Office');
    expect(
      within(screen.getByRole('figure')).getByText('Message from the Sports Office'),
    ).toBeVisible();
    expect(screen.getByText('You have graduated.')).toBeInTheDocument();
    expect(noticeRows()).toEqual({
      Where: SPORTS_OFFICE_PLACE,
      Bring: 'Your Ahmedabad University ID card',
      Email: SPORTS_OFFICE_EMAIL,
    });
    expect(screen.getByRole('link', { name: SPORTS_OFFICE_EMAIL })).toHaveAttribute(
      'href',
      'mailto:sports@ahduni.edu.in',
    );
    expect(screen.queryByRole('link', { name: 'Send new photos' })).not.toBeInTheDocument();
  });

  it('uses the official Sports Office contacts from the Sports Handbook', () => {
    expect(SPORTS_OFFICE_EMAIL).toBe('sports@ahduni.edu.in');
    expect(SPORTS_OFFICE_PLACE).toBe('Office of the Dean of Students, University Centre');
  });
});

describe('ReverifyPage (S13)', () => {
  it('shows when access ended and one button to renew', () => {
    renderAt(
      '/reverify',
      <ReverifyPage />,
      makeMe({ verification_status: 'EXPIRED', verified_until: '2027-06-30' }),
    );
    expectFormalNotice('Time to renew your ID check');
    expect(
      screen.getByText(
        'ID checks are renewed every 6 months, so that the courts stay available to current members of the University.',
      ),
    ).toBeInTheDocument();
    expect(noticeRows()).toEqual({ 'Access ended': '30 June 2027' });
    expect(screen.getByText('30 June 2027')).toHaveAttribute('dateTime', '2027-06-30');
    // The sports office hasn't committed to 1 working day (13 Dec 2026).
    expect(screen.queryByText(/1 working day/)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Photograph both sides of your ID card. It takes about a minute, and approval usually follows within a few working days.',
      ),
    ).toBeInTheDocument();
    // One action only; the old "Re-check my ID" wording is gone.
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Renew my ID check' })).toHaveAttribute(
      'href',
      '/onboarding/photos',
    );
    expect(screen.queryByText(/Re-check my ID|Time to re-check your ID/)).not.toBeInTheDocument();
  });

  it('says access has ended in words when there is no date', () => {
    renderAt(
      '/reverify',
      <ReverifyPage />,
      makeMe({
        verification_status: 'EXPIRED',
        verified_until: null,
        expired_on: null,
        cancelled_after_expiry_count: 3,
      }),
    );
    // No date, so no claim about which bookings were cancelled.
    expect(noticeRows()).toEqual({ 'Access ended': 'Your booking access has ended' });
  });
});

describe('ReverifyPage rules first (ADR-014, 18 Dec 2026)', () => {
  it('while the terms still need agreeing, the one button goes to them', () => {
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
          privacy_current_version: 'built-in',
          privacy_accepted_version: 'built-in',
          privacy_accepted_at: '2026-06-10T10:00:00+05:30',
          must_accept: true,
        },
      }),
    );
    expect(screen.getAllByRole('link')).toHaveLength(1);
    // After agreeing, the gate goes on to the photos (`?next=`), not back to this page.
    expect(screen.getByRole('link', { name: 'Read and agree to the terms' })).toHaveAttribute(
      'href',
      '/terms?next=%2Fonboarding%2Fphotos',
    );
    expect(
      screen.getByText(/^Agree to the terms and conditions, then photograph both sides/),
    ).toBeInTheDocument();
    // The button replaces the separate banner; staff renewing at the desk are not a step here.
    expect(screen.queryByText('Agree to the rules to renew')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/renew you at the desk/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Renew my ID check' })).not.toBeInTheDocument();
  });

  it('once they agreed, the button goes straight to the photos', () => {
    renderAt(
      '/reverify',
      <ReverifyPage />,
      makeMe({ verification_status: 'EXPIRED', verified_until: '2026-12-10' }),
    );
    expect(screen.getByRole('link', { name: 'Renew my ID check' })).toHaveAttribute(
      'href',
      '/onboarding/photos',
    );
    expect(
      screen.queryByRole('link', { name: 'Read and agree to the terms' }),
    ).not.toBeInTheDocument();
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
        `ID checks are renewed ${words}, so that the courts stay available to current members of the University.`,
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
    expect(screen.getByText(/^ID checks are renewed every 6 months,/)).toBeInTheDocument();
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
    expect(noticeRows()).toEqual({
      'Access ended': '1 July 2027',
      Bookings: 'Bookings after 1 July were cancelled',
    });
    unmount();
    renderAt(
      '/reverify',
      <ReverifyPage />,
      makeMe({ ...base, expired_on: '2027-07-01', cancelled_after_expiry_count: 0 }),
    );
    expect(noticeRows()).toEqual({ 'Access ended': '1 July 2027' });
    expect(screen.queryByText(/were cancelled/)).not.toBeInTheDocument();
  });
});

describe('PendingPage (S04)', () => {
  it('says where things stand, when the photos were sent and who we will email', () => {
    const uploaded = '2026-12-11T10:42:00+05:30';
    renderAt(
      '/pending',
      <PendingPage />,
      makeMe({
        email: 'aarav.patel@ahduni.edu.in',
        verification_status: 'PENDING',
        id_card_uploaded_at: uploaded,
      }),
    );
    expectFormalNotice("We're checking your ID");
    expect(
      screen.getByText('Each ID card is reviewed by hand, usually within a few working days.'),
    ).toBeInTheDocument();
    expect(noticeRows()).toEqual({
      Submitted: formatSentAt(uploaded),
      'Decision sent to': 'aarav.patel@ahduni.edu.in',
    });
    // The old timeline (Sent / checks your ID / You can book) is gone.
    expect(screen.queryByText(/In progress|Not yet/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Change my photos' })).toHaveAttribute(
      'href',
      '/onboarding/photos',
    );
  });

  it('leaves out the Submitted row when the upload time is unknown', () => {
    renderAt(
      '/pending',
      <PendingPage />,
      makeMe({ verification_status: 'PENDING', id_card_uploaded_at: null }),
    );
    expect(Object.keys(noticeRows())).toEqual(['Decision sent to']);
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
          privacy_current_version: 'built-in',
          privacy_accepted_version: 'built-in',
          privacy_accepted_at: '2026-12-11T10:42:00+05:30',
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
