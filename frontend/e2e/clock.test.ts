import { describe, expect, it } from 'vitest';
import {
  MAX_OFFSET_SECONDS,
  clockOffsetSeconds,
  istDay,
  istMinutesOfDay,
  msToNextIstHour,
  unsafeStartReason,
} from './clock';

// Instants given in IST (+05:30), the only zone the app uses.
const ist = (local: string) => new Date(`${local}+05:30`);
const afterOffset = (now: Date) => new Date(now.getTime() + clockOffsetSeconds(now) * 1000);

describe('clockOffsetSeconds', () => {
  it('leaves the clock alone before noon IST', () => {
    expect(clockOffsetSeconds(ist('2026-12-15T00:00:00'))).toBe(0);
    expect(clockOffsetSeconds(ist('2026-12-15T11:59:59'))).toBe(0);
  });

  it.each([
    '2026-12-15T12:00:01',
    '2026-12-15T18:30:00',
    '2026-12-15T23:55:00',
    '2026-12-15T23:59:59',
    '2026-12-31T23:59:59', // year end
    '2028-02-29T23:00:00', // leap day
  ])('moves %s back to noon IST the same day', (local) => {
    const moved = afterOffset(ist(local));
    expect(istDay(moved)).toBe(local.slice(0, 10));
    expect(istMinutesOfDay(moved)).toBe(12 * 60);
  });

  it('is never forward and never beyond what the backend accepts', () => {
    for (let minute = 0; minute < 24 * 60; minute += 7) {
      const now = new Date(ist('2026-12-15T00:00:00').getTime() + minute * 60_000);
      const offset = clockOffsetSeconds(now);
      expect(offset).toBeLessThanOrEqual(0);
      expect(offset).toBeGreaterThanOrEqual(-MAX_OFFSET_SECONDS);
      expect(istMinutesOfDay(afterOffset(now))).toBeLessThanOrEqual(12 * 60);
    }
  });

  it('does not depend on the machine time zone (UTC midnight is 05:30 IST)', () => {
    expect(clockOffsetSeconds(new Date('2026-12-15T00:00:00Z'))).toBe(0);
    expect(clockOffsetSeconds(new Date('2026-12-15T18:29:59Z'))).toBe(
      -(23 * 3600 + 59 * 60 + 59 - 12 * 3600),
    );
  });
});

describe('istDay', () => {
  it('turns over at IST midnight, not UTC midnight', () => {
    expect(istDay(ist('2026-12-15T23:59:59'))).toBe('2026-12-15');
    expect(istDay(ist('2026-12-16T00:00:00'))).toBe('2026-12-16');
    expect(istDay(ist('2026-12-15T04:00:00'))).toBe('2026-12-15'); // still 14th in UTC
  });

  it('counts days ahead across month and year ends', () => {
    expect(istDay(ist('2026-12-31T10:00:00'), 1)).toBe('2027-01-01');
    expect(istDay(ist('2028-02-28T10:00:00'), 1)).toBe('2028-02-29');
  });
});

describe('unsafeStartReason', () => {
  it('allows a run until 22:00 IST and refuses after it', () => {
    expect(unsafeStartReason(ist('2026-12-15T12:00:00'))).toBeNull();
    expect(unsafeStartReason(ist('2026-12-15T21:59:59'))).toBeNull();
    expect(unsafeStartReason(ist('2026-12-15T22:00:00'))).toMatch(/pnpm e2e:up/);
    expect(unsafeStartReason(ist('2026-12-15T23:59:00'))).toMatch(/midnight/);
  });

  it('refuses an unreadable server time', () => {
    expect(unsafeStartReason(new Date('not a date'))).toMatch(/valid time/);
  });
});

describe('msToNextIstHour', () => {
  it('counts to the next IST hour, which is half past the UTC hour', () => {
    expect(msToNextIstHour(ist('2026-12-15T12:00:00'))).toBe(3_600_000);
    expect(msToNextIstHour(ist('2026-12-15T12:59:59'))).toBe(1000);
    expect(msToNextIstHour(new Date('2026-12-15T06:45:00Z'))).toBe(45 * 60_000); // 12:15 IST
  });

  it('crosses IST midnight like any other hour', () => {
    expect(msToNextIstHour(ist('2026-12-15T23:58:00'))).toBe(2 * 60_000);
  });
});
