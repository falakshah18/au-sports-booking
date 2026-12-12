import { describe, expect, it } from 'vitest';
import { loginPathFor, safeNextPath } from './next';

describe('safeNextPath', () => {
  it.each([
    '/book',
    '/book?sport=1&venue=2&start=2026-12-12T18%3A00%3A00%2B05%3A30',
    '/invite/abc123',
    '/admin/users#top',
  ])('keeps the same-origin path %s', (path) => {
    expect(safeNextPath(path)).toBe(path);
  });

  it.each([
    '//evil.example',
    'https://evil.example',
    'http://evil.example/book',
    'javascript:alert(1)',
    '/\\evil.example',
    '\\\\evil.example',
    '/\t/evil.example',
    '/ /evil.example',
    'book',
    '',
    '/login',
    '/login?next=/book',
  ])('ignores %j', (value) => {
    expect(safeNextPath(value)).toBeNull();
  });

  it('ignores missing values', () => {
    expect(safeNextPath(null)).toBeNull();
    expect(safeNextPath(undefined)).toBeNull();
  });
});

describe('loginPathFor', () => {
  it('encodes the page the user wanted', () => {
    expect(loginPathFor('/book?sport=1&venue=2')).toBe(
      '/login?next=%2Fbook%3Fsport%3D1%26venue%3D2',
    );
  });
  it('is plain /login for the root or an unsafe path', () => {
    expect(loginPathFor('/')).toBe('/login');
    expect(loginPathFor('//evil.example')).toBe('/login');
  });
});
