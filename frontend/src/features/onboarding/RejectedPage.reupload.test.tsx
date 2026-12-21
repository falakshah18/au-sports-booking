import { screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me } from '@/lib/api/types';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { renderApp } from '@/test/app';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import RejectedPage from './RejectedPage';

/* S11 when staff did not allow new photos (decision H16): "visit the Sports Office", no upload. */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

function renderRejected(me: Me) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(queryKeys.me, me);
  return renderRoutes([{ path: '/rejected', element: <RejectedPage /> }], {
    initialPath: '/rejected',
    session: makeSession(me),
    queryClient,
  });
}

const rejected = (allow_reupload: boolean) =>
  makeMe({
    verification_status: 'REVOKED',
    rejection: {
      reason_code: 'OTHER',
      message: 'You have graduated, so your access was stopped.',
      rejected_at: '2026-12-10T16:40:00+05:30',
      allow_reupload,
    },
  });

describe('RejectedPage without permission to send new photos', () => {
  it('asks the student to visit the Sports Office and offers no upload', () => {
    renderRejected(rejected(false));
    expect(
      screen.getByRole('heading', { level: 1, name: 'Please visit the Sports Office' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your access to book courts has been stopped, and new photos can't be sent online this time. The Sports Office will resolve it with you in person.",
      ),
    ).toBeInTheDocument();
    // The staff message is quoted as it was written.
    expect(
      within(screen.getByRole('figure')).getByText(
        'You have graduated, so your access was stopped.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Send new photos' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Before you retake them/)).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/onboarding/photos"]')).toBeNull();
  });

  it('with permission still leads back to the photos step', () => {
    renderRejected(rejected(true));
    expect(
      screen.getByRole('heading', { level: 1, name: 'Please send your ID photos again' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Send new photos' })).toHaveAttribute(
      'href',
      '/onboarding/photos',
    );
  });

  it('the photos step sends such a student back to /rejected', async () => {
    findUser('u-student-rejected')!.allow_reupload = false;
    const { router } = renderApp('/onboarding/photos', { persona: 'student_rejected' });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Please visit the Sports Office' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/rejected');
  });

  it('a rejected student who may re-upload reaches the photos step once they accepted the rules', async () => {
    const student = findUser('u-student-rejected')!;
    student.terms_accepted_at = new Date().toISOString();
    const { router } = renderApp('/onboarding/photos', { persona: 'student_rejected' });
    expect(
      await screen.findByRole('heading', { name: 'Your Ahmedabad University ID card' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/onboarding/photos');
  });
});
