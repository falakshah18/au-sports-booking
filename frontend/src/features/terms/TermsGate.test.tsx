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
 * ADR-014 (amended 18 Dec 2026): the rules come BEFORE the ID photos, every time (first sign-in,
 * after a rejection, at every renewal). An approval never clears the acceptance; a renewal at the
 * desk ("Extend access", or approving an expired student) takes any agreement on file (product
 * owner, 19 Dec 2026), and only a student with none is held. The mock answers as the API does.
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
  companions: 0,
});

/** The staff-facing refusal of an approval or renewal before the student agreed (400). */
async function expectNotAgreedYet(promise: Promise<unknown>) {
  const error = await errorOf(promise);
  expect(error).toMatchObject({ status: 400, code: 'INVALID_ONBOARDING' });
  expect(error.message).toContain("hasn't agreed to the terms and conditions yet");
}

describe('approval and renewal on the mock API', () => {
  it('approving a waiting student keeps the acceptance given before the photos, so they can book', async () => {
    setPersonaId('student_pending');
    const before = (await getMe())?.terms;
    expect(before?.must_accept).toBe(false);
    // Accepting is allowed at any status and never changes it.
    const me = await acceptTerms({
      terms_accepted: true,
      terms_version: MOCK_TERMS.version,
      privacy_version: 'built-in',
    });
    expect(me.verification_status).toBe('PENDING');

    setPersonaId('admin');
    await updateUserStatus('u-aarav', { status: 'APPROVED' });
    setPersonaId('student_pending');
    const approved = await getMe();
    expect(approved?.verification_status).toBe('APPROVED');
    expect(approved?.terms?.must_accept).toBe(false);
    expect(approved?.terms?.accepted_version).toBe(MOCK_TERMS.version);
    expect((await createBooking(lateSlot())).status).toBe('CONFIRMED');
  });

  it('approving a waiting student who agreed to an older version goes ahead; booking asks them', async () => {
    // Open item 23 (19 Dec 2026): rules published after they agreed never block the desk.
    findUser('u-aarav')!.terms_version = '2026-12-14';
    setPersonaId('admin');
    expect((await updateUserStatus('u-aarav', { status: 'APPROVED' })).verification_status).toBe(
      'APPROVED',
    );
    setPersonaId('student_pending');
    expect((await getMe())?.terms?.must_accept).toBe(true);
    await expect(errorOf(createBooking(lateSlot()))).resolves.toMatchObject({
      status: 403,
      code: 'TERMS_NOT_ACCEPTED',
    });
    await acceptTerms({
      terms_accepted: true,
      terms_version: MOCK_TERMS.version,
      privacy_version: 'built-in',
    });
    expect((await createBooking(lateSlot())).status).toBe('CONFIRMED');
  });

  it('approving a waiting student who never agreed to the rules is refused until they agree', async () => {
    findUser('u-aarav')!.terms_version = null;
    findUser('u-aarav')!.terms_accepted_at = null;
    setPersonaId('admin');
    await expectNotAgreedYet(updateUserStatus('u-aarav', { status: 'APPROVED' }));
    expect(findUser('u-aarav')!.verification_status).toBe('PENDING');
  });

  it('a desk renewal agreed to before new rules were published goes ahead (open item 23)', async () => {
    setPersonaId('student_expired');
    await acceptTerms({
      terms_accepted: true,
      terms_version: MOCK_TERMS.version,
      privacy_version: 'built-in',
    });
    findUser('u-student-expired')!.terms_version = '2026-12-14'; // as if newer rules came since
    setPersonaId('admin');
    const renewed = await updateUserVerification('u-student-expired', {
      verified_until: addDays(mockToday(), 30),
    });
    expect(renewed.verification_status).toBe('APPROVED');
  });

  const renewals = [
    ['approve', () => updateUserStatus('u-student-expired', { status: 'APPROVED' })],
    [
      'extend access',
      () =>
        updateUserVerification('u-student-expired', {
          verified_until: addDays(mockToday(), 30),
        }),
    ],
  ] as const;

  it.each(renewals)(
    'a desk renewal (%s) takes the agreement already on file, from before the access ended',
    async (_, renew) => {
      // Product owner, 19 Dec 2026: any agreement on file is enough for the desk.
      setPersonaId('student_expired');
      expect((await getMe())?.terms?.must_accept).toBe(true); // the app still asks before photos
      setPersonaId('admin');
      expect((await renew()).verification_status).toBe('APPROVED');
      setPersonaId('student_expired');
      expect((await getMe())?.terms?.must_accept).toBe(false);
      expect((await createBooking(lateSlot())).status).toBe('CONFIRMED');
    },
  );

  it.each(renewals)(
    'a desk renewal (%s) waits while the expired student has no agreement on file',
    async (_, renew) => {
      findUser('u-student-expired')!.terms_accepted_at = null;
      findUser('u-student-expired')!.terms_version = null;
      setPersonaId('admin');
      await expectNotAgreedYet(renew());
      expect(findUser('u-student-expired')!.verification_status).toBe('EXPIRED');

      // The student agrees in the app ...
      setPersonaId('student_expired');
      await acceptTerms({
        terms_accepted: true,
        terms_version: MOCK_TERMS.version,
        privacy_version: 'built-in',
      });

      // ... and the renewal goes ahead without clearing it.
      setPersonaId('admin');
      expect((await renew()).verification_status).toBe('APPROVED');
      setPersonaId('student_expired');
      expect((await getMe())?.terms?.must_accept).toBe(false);
      expect((await createBooking(lateSlot())).status).toBe('CONFIRMED');
    },
  );

  it('booking is refused with 403 TERMS_NOT_ACCEPTED when the rules changed', async () => {
    setPersonaId('student_terms');
    await expect(errorOf(createBooking(lateSlot()))).resolves.toEqual({
      status: 403,
      code: 'TERMS_NOT_ACCEPTED',
      message: 'Please accept the current terms and conditions before you book.',
    });
    await acceptTerms({
      terms_accepted: true,
      terms_version: MOCK_TERMS.version,
      privacy_version: 'built-in',
    });
    expect((await createBooking(lateSlot())).status).toBe('CONFIRMED');
  });

  it('refuses an acceptance of another version', async () => {
    findUser('u-student-approved')!.terms_version = null;
    findUser('u-student-approved')!.terms_accepted_at = null;
    setPersonaId('student_approved');
    await expect(
      errorOf(
        acceptTerms({
          terms_accepted: true,
          terms_version: '1999-01-01',
          privacy_version: 'built-in',
        }),
      ),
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
