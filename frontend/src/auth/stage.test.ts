import { describe, expect, it } from 'vitest';
import type { Me, MeTerms, VerificationStatus } from '@/lib/api/types';
import { makeMe } from '@/test/utils';
import {
  homePathFor,
  mustAcceptBeforePhotos,
  owesTerms,
  staffMayBook,
  staffOwesTerms,
  STAGE_HOME,
  studentStage,
  termsPath,
} from './stage';

/**
 * `GET /me` `terms` (ADR-014, 18 Dec 2026): `must_accept` is true before every upload of photos
 * (new, rejected and expired students) and when new rules are published (any status).
 */
const owing: MeTerms = {
  current_version: '2026-12-18',
  accepted_version: null,
  accepted_at: null,
  privacy_current_version: 'built-in',
  privacy_accepted_version: null,
  privacy_accepted_at: null,
  must_accept: true,
};

describe('studentStage / homePathFor', () => {
  it.each<[VerificationStatus, boolean, string]>([
    ['APPROVED', true, '/book'],
    ['PENDING', true, '/pending'],
    ['REVOKED', true, '/rejected'],
    ['EXPIRED', true, '/reverify'],
    // Onboarding not finished wins over any status.
    ['PENDING', false, '/onboarding/photos'],
    ['APPROVED', false, '/onboarding/photos'],
  ])('%s, onboarding_complete=%s → %s', (status, complete, path) => {
    const me = makeMe({ verification_status: status, onboarding_complete: complete });
    expect(STAGE_HOME[studentStage(me)]).toBe(path);
    expect(homePathFor(me)).toBe(path);
  });

  it('has no separate stage for the terms: they are a gate before the photos', () => {
    expect(Object.keys(STAGE_HOME)).toEqual([
      'needs_onboarding',
      'pending',
      'rejected',
      'expired',
      'approved',
    ]);
    expect(studentStage(makeMe({ terms: owing, onboarding_complete: false }))).toBe(
      'needs_onboarding',
    );
    expect(studentStage(makeMe({ terms: owing, verification_status: 'PENDING' }))).toBe('pending');
    expect(studentStage(makeMe({ terms: owing, verification_status: 'REVOKED' }))).toBe('rejected');
    expect(studentStage(makeMe({ terms: owing, verification_status: 'EXPIRED' }))).toBe('expired');
    expect(studentStage(makeMe({ terms: owing, verification_status: 'APPROVED' }))).toBe(
      'approved',
    );
    expect(studentStage(makeMe({ terms: { ...owing, must_accept: false } }))).toBe('approved');
  });

  it('sends a new student to the rules gate before the photos', () => {
    const me = makeMe({ verification_status: 'PENDING', onboarding_complete: false, terms: owing });
    expect(mustAcceptBeforePhotos(me)).toBe(true);
    expect(owesTerms(me)).toBe(true);
    expect(homePathFor(me)).toBe('/terms');
    const accepted = makeMe({
      verification_status: 'PENDING',
      onboarding_complete: false,
      terms: { ...owing, must_accept: false },
    });
    expect(owesTerms(accepted)).toBe(false);
    expect(homePathFor(accepted)).toBe('/onboarding/photos');
  });

  it('sends an approved student to the gate only when new rules need accepting', () => {
    const me = makeMe({ verification_status: 'APPROVED', terms: owing });
    expect(owesTerms(me)).toBe(true);
    expect(homePathFor(me)).toBe('/terms');
    const approved = makeMe({ verification_status: 'APPROVED' });
    expect(owesTerms(approved)).toBe(false);
    expect(homePathFor(approved)).toBe('/book');
  });

  it('asks a rejected, expired or waiting student only when they go to send photos', () => {
    const cases: [VerificationStatus, string][] = [
      ['REVOKED', '/rejected'],
      ['EXPIRED', '/reverify'],
      ['PENDING', '/pending'],
    ];
    for (const [status, home] of cases) {
      const me = makeMe({ verification_status: status, terms: owing });
      expect(mustAcceptBeforePhotos(me)).toBe(true);
      expect(owesTerms(me)).toBe(false);
      expect(homePathFor(me)).toBe(home);
    }
  });

  it('never asks staff', () => {
    expect(mustAcceptBeforePhotos(makeMe({ role: 'admin', terms: null }))).toBe(false);
    expect(owesTerms(makeMe({ role: 'super_admin', terms: null }))).toBe(false);
  });

  it('builds the rules gate path with the page to come back to', () => {
    expect(termsPath()).toBe('/terms');
    expect(termsPath('/onboarding/photos')).toBe('/terms?next=%2Fonboarding%2Fphotos');
  });

  it('treats an unknown status from a newer API as waiting, never as approved', () => {
    const me = makeMe({ verification_status: 'SUSPENDED' as unknown as VerificationStatus });
    expect(studentStage(me)).toBe('pending');
  });

  it('sends every staff role to /admin whatever their status, and nobody to /login', () => {
    for (const role of ['super_admin', 'admin'] as const) {
      expect(homePathFor(makeMe({ role, onboarding_complete: false }))).toBe('/admin');
      expect(homePathFor(makeMe({ role, terms: owing }))).toBe('/admin');
    }
    expect(homePathFor(null)).toBe('/login');
    expect(homePathFor(undefined)).toBe('/login');
  });

  it('never routes a student to a staff page', () => {
    const statuses: VerificationStatus[] = ['PENDING', 'APPROVED', 'REVOKED', 'EXPIRED'];
    for (const status of statuses) {
      for (const complete of [true, false]) {
        for (const must_accept of [true, false]) {
          const me: Me = makeMe({
            verification_status: status,
            onboarding_complete: complete,
            terms: { ...owing, must_accept },
          });
          expect(homePathFor(me)).not.toMatch(/^\/admin/);
        }
      }
    }
  });
});

describe('staff booking for themselves (ADR-017)', () => {
  const staff = (overrides: Parameters<typeof makeMe>[0] = {}) =>
    makeMe({ role: 'admin', verified_until: null, id_card_uploaded_at: null, ...overrides });

  it('follows can_book from GET /me', () => {
    expect(staffMayBook(staff())).toBe(true);
    expect(staffMayBook(staff({ can_book: false }))).toBe(false);
    // A personal-account Super admin: the server sends can_book false and no terms.
    expect(
      staffMayBook(
        makeMe({ role: 'super_admin', email: 'owner@gmail.com', can_book: false, terms: null }),
      ),
    ).toBe(false);
    // Never a student, whatever can_book says: they use their stage.
    expect(staffMayBook(makeMe({ can_book: true }))).toBe(false);
  });

  it('owes the rules only when the server says so, and only if they can book', () => {
    const owing = {
      current_version: '2026-12-19',
      accepted_version: null,
      accepted_at: null,
      privacy_current_version: 'built-in',
      privacy_accepted_version: null,
      privacy_accepted_at: null,
      must_accept: true,
    };
    expect(staffOwesTerms(staff({ terms: owing }))).toBe(true);
    expect(staffOwesTerms(staff())).toBe(false);
    expect(staffOwesTerms(staff({ terms: owing, can_book: false }))).toBe(false);
  });

  it('keeps staff landing on /admin, even when they owe the rules', () => {
    expect(
      homePathFor(
        staff({
          terms: {
            current_version: '2026-12-19',
            accepted_version: null,
            accepted_at: null,
            privacy_current_version: 'built-in',
            privacy_accepted_version: null,
            privacy_accepted_at: null,
            must_accept: true,
          },
        }),
      ),
    ).toBe('/admin');
  });
});
