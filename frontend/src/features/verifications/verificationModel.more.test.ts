import { describe, expect, it } from 'vitest';
import {
  FILTERS,
  firstName,
  latestVerifiedUntil,
  MAX_VERIFIED_UNTIL_MONTHS,
  REJECT_REASONS,
  studentName,
  paramsFor,
  renewalLabel,
  sentLine,
  verifiedUntilOutOfRange,
  waitedLong,
  waitedShort,
} from './verificationModel';

const NOW = Date.parse('2026-12-11T14:20:00+05:30');

describe('queue filters', () => {
  it('maps each filter to the API status and adds a trimmed search', () => {
    expect(FILTERS.map((f) => f.id)).toEqual([
      'waiting',
      'approved',
      'rejected',
      'expired',
      'expiring',
    ]);
    const firstPage = { page: 1, page_size: 25 };
    expect(paramsFor('waiting', '')).toEqual({ status: 'PENDING', ...firstPage });
    expect(paramsFor('rejected', '   ')).toEqual({ status: 'REVOKED', ...firstPage });
    expect(paramsFor('expiring', '  neha ', 3)).toEqual({
      status: 'APPROVED',
      expiring_within_days: 30,
      q: 'neha',
      page: 3,
      page_size: 25,
    });
    // Odd input is passed through as text (the API escapes LIKE wildcards).
    expect(paramsFor('approved', "%_' OR 1=1")).toEqual({
      status: 'APPROVED',
      q: "%_' OR 1=1",
      ...firstPage,
    });
  });
});

describe('waiting times', () => {
  it('writes short and long forms, never negative', () => {
    expect(waitedShort('2026-12-11T13:40:00+05:30', NOW)).toBe('40 min');
    expect(waitedShort('2026-12-11T09:20:00+05:30', NOW)).toBe('5 h');
    expect(waitedShort('2026-12-09T14:00:00+05:30', NOW)).toBe('2 d');
    expect(waitedShort('2026-12-11T15:00:00+05:30', NOW)).toBe('0 min');
    expect(waitedLong('2026-12-11T14:19:00+05:30', NOW)).toBe('1 minute');
    expect(waitedLong('2026-12-11T13:20:00+05:30', NOW)).toBe('1 hour');
    expect(waitedLong('2026-12-09T14:20:00+05:30', NOW)).toBe('2 days');
    expect(waitedLong('2026-12-10T14:21:00+05:30', NOW)).toBe('23 hours');
  });

  it('says when the photos were sent, by the IST day', () => {
    expect(sentLine(null, NOW)).toBe('photos not sent');
    expect(sentLine('2026-12-11T10:42:00+05:30', NOW)).toBe('sent today 10:42 AM');
    expect(sentLine('2026-12-10T18:31:00Z', NOW)).toBe('sent today 12:01 AM');
    expect(sentLine('2026-12-10T16:00:00+05:30', NOW)).toBe('sent Thu 10 Dec 4:00 PM');
    expect(sentLine('2026-12-11T10:42:00+05:30', null)).toBe('sent Fri 11 Dec 10:42 AM');
  });
});

describe('labels', () => {
  it('copes with missing details', () => {
    expect(firstName(' Neha Sharma')).toBe('Neha');
    expect(studentName({ full_name: null, email: 'neha.s@ahduni.edu.in' })).toBe(
      'neha.s@ahduni.edu.in',
    );
    expect(studentName({ full_name: 'Neha Sharma', email: 'neha.s@ahduni.edu.in' })).toBe(
      'Neha Sharma',
    );
    expect(renewalLabel('2027-06-11', '2026-12-11')).toBe('6 months from today');
    expect(renewalLabel('2027-06-11', undefined)).toBe('the usual renewal');
  });
});

describe('reject reasons', () => {
  it('has no programme/year reject reason any more', () => {
    expect(REJECT_REASONS.map((r) => r.code)).not.toContain('PROGRAM_YEAR_MISMATCH');
    expect(REJECT_REASONS.map((r) => r.label).join(' ')).not.toMatch(/programme|year/i);
  });
});

describe('one-off end dates: today to 60 months ahead (#88, decided 13 Dec 2026)', () => {
  it('the last allowed day is 60 months on, with the month-end clamp', () => {
    expect(MAX_VERIFIED_UNTIL_MONTHS).toBe(60);
    expect(latestVerifiedUntil('2026-12-15')).toBe('2031-12-15');
    expect(latestVerifiedUntil('2028-02-29')).toBe('2033-02-28');
    expect(latestVerifiedUntil(undefined)).toBeUndefined();
  });

  it('both ends are allowed; a day outside either end is out of range', () => {
    expect(verifiedUntilOutOfRange('2026-12-15', '2026-12-15')).toBe(false);
    expect(verifiedUntilOutOfRange('2031-12-15', '2026-12-15')).toBe(false);
    expect(verifiedUntilOutOfRange('2026-12-14', '2026-12-15')).toBe(true);
    expect(verifiedUntilOutOfRange('2031-12-16', '2026-12-15')).toBe(true);
    // Before the server date is known, the server decides.
    expect(verifiedUntilOutOfRange('2099-01-01', undefined)).toBe(false);
  });
});
