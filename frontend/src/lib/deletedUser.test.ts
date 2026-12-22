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

describe('the address the API really writes (models.user.tombstone_email, 22 Dec 2026)', () => {
  // `deleted-<id as 32 hex digits>@deleted.invalid`: the old pattern only knew `@invalid`, so
  // History and the Activity log showed this address instead of "Deleted user".
  const real = 'deleted-0b6f3c1e9f2a4c1d8e7a3b5d2c1a0f9e@deleted.invalid';

  it('recognises it', () => {
    expect(isDeletedUserEmail(real)).toBe(true);
    expect(isDeletedUserEmail(` ${real.toUpperCase()} `)).toBe(true);
  });

  it('rewrites it inside a sentence', () => {
    expect(withoutDeletedUserEmails(`${real} accepted the terms and conditions`)).toBe(
      'A deleted user accepted the terms and conditions',
    );
    expect(withoutDeletedUserEmails(`Sonia Mehta approved ${real}'s ID`)).toBe(
      "Sonia Mehta approved a deleted user's ID",
    );
  });

  it.each([
    'deleted-abc@notdeleted.invalid',
    'deleted-abc@deleted.invalid.ahduni.edu.in',
    'deleted-abc@deleted-invalid',
    'riya@deleted.invalid',
    'deleted-@deleted.invalid',
  ])('does not mistake %j for one', (email) => {
    expect(isDeletedUserEmail(email)).toBe(false);
  });
});
