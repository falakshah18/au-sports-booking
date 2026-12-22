import { screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';

/**
 * The ID photos page's way back (22 Dec 2026, found by checking every page in the browser): a
 * student who opened it from their status page ("Change my photos", "Send new photos", "Renew")
 * can go back without sending anything. A new student, for whom it is the first step, has none.
 */

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const HEADING = { level: 1, name: 'Your Ahmedabad University ID card' } as const;

describe('Back on the ID photos page', () => {
  it('takes a waiting student who chose "Change my photos" back to /pending', async () => {
    const { user, router } = renderApp('/pending', { persona: 'student_pending' });
    await user.click(await screen.findByRole('link', { name: 'Change my photos' }));
    await screen.findByRole('heading', HEADING);

    await user.click(screen.getByRole('link', { name: 'Back' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/pending'));
  });

  it('falls back to /pending when the page was opened directly', async () => {
    renderApp('/onboarding/photos', { persona: 'student_pending' });
    await screen.findByRole('heading', HEADING);

    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/pending');
  });

  it('shows no Back to a new student: the photos are their first step', async () => {
    const { findUser } = await import('@/mocks/rules');
    const student = findUser('u-student-new')!;
    student.terms_accepted_at = new Date().toISOString();
    student.terms_version = (await import('@/mocks/terms')).MOCK_TERMS.version;
    student.privacy_accepted_at = student.terms_accepted_at;
    student.privacy_version = 'built-in';
    renderApp('/onboarding/photos', { persona: 'student_new' });
    await screen.findByRole('heading', HEADING);

    expect(screen.queryByRole('link', { name: 'Back' })).not.toBeInTheDocument();
  });
});
