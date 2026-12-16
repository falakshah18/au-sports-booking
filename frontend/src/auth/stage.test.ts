import { describe, expect, it } from 'vitest';
import type { Me, VerificationStatus } from '@/lib/api/types';
import { makeMe } from '@/test/utils';
import { homePathFor, owesTerms, STAGE_HOME, studentStage, waitingOwesTerms } from './stage';

describe('studentStage / homePathFor', () => {
  it.each<[VerificationStatus, boolean, string]>([
    ['APPROVED', true, '/book'],
    ['PENDING', true, '/pending'],
    ['REVOKED', true, '/rejected'],
    ['EXPIRED', true, '/reverify'],
    // Onboarding not finished wins over any status.
    ['PENDING', false, '/onboarding/details'],
    ['APPROVED', false, '/onboarding/details'],
  ])('%s, onboarding_complete=%s → %s', (status, complete, path) => {
    const me = makeMe({ verification_status: status, onboarding_complete: complete });
    expect(STAGE_HOME[studentStage(me)]).toBe(path);
    expect(homePathFor(me)).toBe(path);
  });

  it('treats an unknown status from a newer API as waiting, never as approved', () => {
    const me = makeMe({ verification_status: 'SUSPENDED' as unknown as VerificationStatus });
    expect(studentStage(me)).toBe('pending');
  });

  it('sends every staff role to /admin whatever their status, and nobody to /login', () => {
    for (const role of ['super_admin', 'reception_admin', 'view_only'] as const) {
      expect(homePathFor(makeMe({ role, onboarding_complete: false }))).toBe('/admin');
    }
    expect(homePathFor(null)).toBe('/login');
    expect(homePathFor(undefined)).toBe('/login');
  });

  it('never routes a student to a staff page', () => {
    const statuses: VerificationStatus[] = ['PENDING', 'APPROVED', 'REVOKED', 'EXPIRED'];
    for (const status of statuses) {
      for (const complete of [true, false]) {
        const me: Me = makeMe({ verification_status: status, onboarding_complete: complete });
        expect(homePathFor(me)).not.toMatch(/^\/admin/);
      }
    }
  });
});

describe('waitingOwesTerms (#86, 16 Dec 2026)', () => {
  const owing = {
    current_version: '2026-12-16',
    accepted_version: '2026-12-14',
    accepted_at: '2026-12-11T10:42:00+05:30',
    must_accept: true,
  };
  it('is true only for a waiting student who sent their ID and owes the current terms', () => {
    expect(waitingOwesTerms(makeMe({ verification_status: 'PENDING', terms: owing }))).toBe(true);
    expect(
      waitingOwesTerms(
        makeMe({ verification_status: 'PENDING', terms: { ...owing, must_accept: false } }),
      ),
    ).toBe(false);
    // Not sent yet: they tick the box with their photos instead.
    expect(
      waitingOwesTerms(
        makeMe({ verification_status: 'PENDING', onboarding_complete: false, terms: owing }),
      ),
    ).toBe(false);
    for (const status of ['APPROVED', 'REVOKED', 'EXPIRED'] as const) {
      expect(waitingOwesTerms(makeMe({ verification_status: status, terms: owing }))).toBe(false);
    }
    // The approved rules gate stays separate (and forced).
    expect(owesTerms(makeMe({ verification_status: 'PENDING', terms: owing }))).toBe(false);
  });
});

describe('owesTerms: the forced rules gate (#86 first sign-in, R6)', () => {
  const owing = {
    current_version: '2026-12-14',
    accepted_version: null,
    accepted_at: null,
    must_accept: true,
  };
  it('sends a new student to the gate before Your details, and only while they owe the terms', () => {
    const fresh = { verification_status: 'PENDING', onboarding_complete: false } as const;
    expect(owesTerms(makeMe({ ...fresh, terms: owing }))).toBe(true);
    expect(owesTerms(makeMe({ ...fresh, terms: { ...owing, must_accept: false } }))).toBe(false);
    expect(owesTerms(makeMe({ verification_status: 'APPROVED', terms: owing }))).toBe(true);
  });

  it('never gates an expired student, even one whose photos were deleted (they are asked on the photos step every renewal, and POST /me/terms never clears it)', () => {
    for (const onboarding_complete of [true, false]) {
      expect(
        owesTerms(makeMe({ verification_status: 'EXPIRED', onboarding_complete, terms: owing })),
      ).toBe(false);
    }
  });
});
