import { describe, expect, it } from 'vitest';
import type { Me, VerificationStatus } from '@/lib/api/types';
import { makeMe } from '@/test/utils';
import { homePathFor, STAGE_HOME, studentStage } from './stage';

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

  it('sends an approved student who must accept the terms to /terms', () => {
    const me = makeMe({ verification_status: 'APPROVED', must_accept_terms: true });
    expect(studentStage(me)).toBe('needs_terms');
    expect(STAGE_HOME.needs_terms).toBe('/terms');
    expect(homePathFor(me)).toBe('/terms');
  });

  it('only shows the terms once the ID is approved (other stages win)', () => {
    expect(studentStage(makeMe({ must_accept_terms: true, onboarding_complete: false }))).toBe(
      'needs_onboarding',
    );
    expect(studentStage(makeMe({ must_accept_terms: true, verification_status: 'PENDING' }))).toBe(
      'pending',
    );
    expect(studentStage(makeMe({ must_accept_terms: true, verification_status: 'REVOKED' }))).toBe(
      'rejected',
    );
    expect(studentStage(makeMe({ must_accept_terms: true, verification_status: 'EXPIRED' }))).toBe(
      'expired',
    );
    expect(studentStage(makeMe({ must_accept_terms: false }))).toBe('approved');
  });

  it('treats an unknown status from a newer API as waiting, never as approved', () => {
    const me = makeMe({ verification_status: 'SUSPENDED' as unknown as VerificationStatus });
    expect(studentStage(me)).toBe('pending');
  });

  it('sends every staff role to /admin whatever their status, and nobody to /login', () => {
    for (const role of ['super_admin', 'admin'] as const) {
      expect(homePathFor(makeMe({ role, onboarding_complete: false }))).toBe('/admin');
      expect(homePathFor(makeMe({ role, must_accept_terms: true }))).toBe('/admin');
    }
    expect(homePathFor(null)).toBe('/login');
    expect(homePathFor(undefined)).toBe('/login');
  });

  it('never routes a student to a staff page', () => {
    const statuses: VerificationStatus[] = ['PENDING', 'APPROVED', 'REVOKED', 'EXPIRED'];
    for (const status of statuses) {
      for (const complete of [true, false]) {
        for (const terms of [true, false]) {
          const me: Me = makeMe({
            verification_status: status,
            onboarding_complete: complete,
            must_accept_terms: terms,
          });
          expect(homePathFor(me)).not.toMatch(/^\/admin/);
        }
      }
    }
  });
});
