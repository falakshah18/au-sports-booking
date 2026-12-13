import { describe, expect, it } from 'vitest';
import { safeNext } from './safeNext';

describe('safeNext', () => {
  it.each(['/book', '/book?sport=1&venue=3&start=2026-12-11T17%3A00%3A00%2B05%3A30', '/book#x'])(
    'keeps %s',
    (p) => expect(safeNext(p)).toBe(p),
  );

  it.each([
    'https://evil.example/book',
    '//evil.example',
    '/\\evil.example',
    '/admin',
    '/bookings',
    '/bookx',
    '/book/../admin',
    '/book/x',
    '%2F%2Fevil.example',
    '/%2Fevil.example',
    '/%5Cevil.example',
    '/\tbook',
    'javascript:alert(1)',
    '',
    null,
    undefined,
  ])('falls back for %s', (p) => expect(safeNext(p)).toBe('/'));

  it('uses a custom fallback', () => expect(safeNext('/admin', '/home')).toBe('/home'));
});
