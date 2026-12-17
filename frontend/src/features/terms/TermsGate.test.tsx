import { screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isApiError } from '@/lib/api/client';
import {
  acceptTerms,
  createBooking,
  getMe,
  updateUserStatus,
  updateUserVerification,
} from '@/lib/api/endpoints';
import { addDays, istDateTime } from '@/lib/time';
import { mockToday } from '@/mocks/clock';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { findUser } from '@/mocks/rules';
import { MOCK_TERMS } from '@/mocks/terms';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * ADR-014 (14 Dec 2026): every approval or renewal — approving a waiting or expired student, or
 * "Extend access" on an expired one — uses up the acceptance on file, then the student must accept
 * the current terms (the rules gate) before booking. The mock answers as the API does.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error))
      return { status: error.status, code: error.code, message: error.message };
    throw error;
  }
  throw new Error('expected the request to fail');
}

/** A slot later today on Badminton Court 1 that nobody holds (the mock clock is 2:20 PM). */
const lateSlot = () => ({
  venue_id: 1,
  start_time: istDateTime(mockToday(), '16:00'),
  end_time: istDateTime(mockToday(), '17:00'),
});

describe('desk renewal on the mock API', () => {
  it.each([
    ['approve', () => updateUserStatus('u-student-expired', { status: 'APPROVED' })],
    [
      'extend access',
      () =>
        updateUserVerification('u-student-expired', {
          verified_until: addDays(mockToday(), 30),
        }),
    ],
  ])('%s goes ahead with an old acceptance, then booking waits for the terms', async (_, renew) => {
    findUser('u-student-expired')!.terms_version = '2026-01-01';
    setPersonaId('admin');
    const renewed = await renew();
    expect(renewed.verification_status).toBe('APPROVED');

    setPersonaId('student_expired');
    expect((await getMe())?.terms?.must_accept).toBe(true);
    await expect(errorOf(createBooking(lateSlot()))).resolves.toEqual({
      status: 403,
      code: 'TERMS_NOT_ACCEPTED',
      message: 'Please accept the current terms and conditions before you book.',
    });

    const me = await acceptTerms({ terms_accepted: true, terms_version: MOCK_TERMS.version });
    expect(me.terms?.must_accept).toBe(false);
    expect((await createBooking(lateSlot())).status).toBe('CONFIRMED');
  });

  it('approving a waiting student asks them to accept; before approval nobody asks', async () => {
    setPersonaId('student_pending');
    expect((await getMe())?.terms?.must_accept).toBe(false);
    await expect(
      errorOf(acceptTerms({ terms_accepted: true, terms_version: MOCK_TERMS.version })),
    ).resolves.toMatchObject({ status: 409, code: 'INVALID_STATUS_TRANSITION' });

    setPersonaId('admin');
    await updateUserStatus('u-aarav', { status: 'APPROVED' });
    setPersonaId('student_pending');
    const me = await getMe();
    expect(me?.verification_status).toBe('APPROVED');
    expect(me?.terms?.must_accept).toBe(true);
    expect(me?.terms?.accepted_version).toBeNull();
  });

  it('refuses an acceptance of another version', async () => {
    findUser('u-student-approved')!.terms_version = null;
    findUser('u-student-approved')!.terms_accepted_at = null;
    setPersonaId('student_approved');
    await expect(
      errorOf(acceptTerms({ terms_accepted: true, terms_version: '1999-01-01' })),
    ).resolves.toMatchObject({ status: 400, code: 'INVALID_ONBOARDING' });
  });
});

describe('the rules gate in the app', () => {
  it('sends an approved student who owes the terms to /terms, and back to booking after agreeing', async () => {
    const ananya = findUser('u-student-approved')!;
    ananya.terms_accepted_at = null;
    ananya.terms_version = null;
    const { user, router } = renderApp('/book', { persona: 'student_approved' });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Terms and conditions' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/terms');
    await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await screen.findByRole('heading', { level: 1, name: /Book/ });
    expect(router.state.location.pathname).toBe('/book');
    expect(ananya.terms_version).toBe(MOCK_TERMS.version);
  });

  it('leaves a student who already agreed on the booking page', async () => {
    const { router } = renderApp('/book', { persona: 'student_approved' });
    await screen.findByRole('heading', { level: 1, name: /Book/ });
    expect(router.state.location.pathname).toBe('/book');
  });
});
