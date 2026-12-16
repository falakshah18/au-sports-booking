import { screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { updateUserStatus } from '@/lib/api/endpoints';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { findUser } from '@/mocks/rules';
import { MOCK_TERMS } from '@/mocks/terms';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Decided 16 Dec 2026 (#86): a student who is still WAITING for their ID check when a Super admin
 * publishes new rules only agrees to the new rules (`POST /me/terms`, the same agree box as the
 * rules gate on /terms). They send no new details or photos and keep their place in the ID-check
 * queue; staff can approve them once they have agreed.
 */
beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  // Load the lazy pages up front: under a busy full run the import alone can outlast findBy*.
  await Promise.all([
    import('@/features/onboarding/PendingPage'),
    import('@/features/terms/TermsPage'),
  ]);
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

describe('a waiting student after new rules are published', () => {
  it('agrees on /terms without sending new photos, then waits on /pending again', async () => {
    const waiting = findUser('u-aarav')!;
    waiting.terms_version = '2026-01-01';
    const photosSentAt = waiting.id_card_uploaded_at;
    const { user, router } = renderApp('/pending', { persona: 'student_pending' });

    await user.click(await screen.findByRole('link', { name: 'Agree to the new terms' }));

    expect(router.state.location.pathname).toBe('/terms');
    expect(
      await screen.findByRole('heading', { name: 'Agree to the new rules' }, { timeout: 2000 }),
    ).toBeInTheDocument();
    expect(screen.getByText(/You don't need to send your photos again/)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/pending'));
    expect(await screen.findByText("We're checking your ID")).toBeInTheDocument();
    expect(screen.queryByText('The terms and conditions have changed')).not.toBeInTheDocument();
    expect(waiting.terms_version).toBe(MOCK_TERMS.version);
    expect(waiting.verification_status).toBe('PENDING');
    expect(waiting.id_card_uploaded_at).toBe(photosSentAt);
  });

  it('can be approved by staff once they have agreed, and not before', async () => {
    const waiting = findUser('u-aarav')!;
    waiting.terms_version = '2026-01-01';
    setPersonaId('reception_admin');

    await expect(updateUserStatus('u-aarav', { status: 'APPROVED' })).rejects.toMatchObject({
      code: 'INVALID_ONBOARDING',
      message:
        "This student hasn't agreed to the current terms and conditions yet. The app asks them to agree when they next open it; you can approve them after that.",
    });

    waiting.terms_version = MOCK_TERMS.version;
    await expect(updateUserStatus('u-aarav', { status: 'APPROVED' })).resolves.toMatchObject({
      verification_status: 'APPROVED',
    });
  });
});
