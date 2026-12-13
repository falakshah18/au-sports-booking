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

describe('safeNext against encoded and look-alike paths (audit of #230)', () => {
  it.each([
    '/book/',
    '/book/.',
    '/book/..',
    '/book%2F..%2Fadmin',
    '/book/..%2Fadmin',
    '/%62ook',
    '/Book',
    '/BOOK',
    '/ｂook',
    '/book\\',
    '/book\\..\\admin',
    '/book\n',
    '/book\u0000',
    '/book ',
    ' /book',
    '/.//evil.example/book',
    '/login?next=/book',
    'book',
    '?next=/book',
    '#/book',
    'http:/book',
    'data:text/html,/book',
    `/${'a'.repeat(10_000)}`,
  ])('falls back for %j', (p) => expect(safeNext(p)).toBe('/'));

  it.each([
    '/book?sport=1&venue=3&start=2026-12-11T17:00:00Z',
    '/book?next=//evil.example', // only the path matters; the query stays on /book
    '/book#//evil.example',
  ])('keeps %j on /book', (p) => {
    const next = safeNext(p);
    expect(next).toBe(p);
    expect(new URL(next, 'https://app.invalid').origin).toBe('https://app.invalid');
  });
});
