import { describe, expect, it } from 'vitest';
import { isDeletedUserEmail, withoutDeletedUserEmails } from './deletedUser';

const tombstone = 'deleted-0b6f3c1e-9f2a-4c1d-8e7a-3b5d2c1a0f9e@invalid';

describe('anonymised users (G29 tombstone emails)', () => {
  it('recognises the tombstone address and nothing else', () => {
    expect(isDeletedUserEmail(tombstone)).toBe(true);
    expect(isDeletedUserEmail(tombstone.toUpperCase())).toBe(true);
    expect(isDeletedUserEmail('deleted-someone@ahduni.edu.in')).toBe(false);
    expect(isDeletedUserEmail('riya@invalid.ahduni.edu.in')).toBe(false);
    expect(isDeletedUserEmail(null)).toBe(false);
    expect(isDeletedUserEmail('')).toBe(false);
  });

  it('rewrites tombstones inside a sentence, capitalised at the start', () => {
    expect(withoutDeletedUserEmails(`${tombstone} accepted the terms and conditions`)).toBe(
      'A deleted user accepted the terms and conditions',
    );
    expect(withoutDeletedUserEmails(`Sonia Mehta approved ${tombstone}'s ID`)).toBe(
      "Sonia Mehta approved a deleted user's ID",
    );
    expect(withoutDeletedUserEmails('Nothing to change here')).toBe('Nothing to change here');
  });
});
