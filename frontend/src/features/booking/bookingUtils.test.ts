import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/client';
import type { Booking, CourtSlots, PublicSettings, Slot } from '@/lib/api/types';
import { makeMe } from '@/test/utils';
import {
  bookingErrorNotice,
  cancelErrorMessage,
  cancelInfo,
  closedText,
  confirmLines,
  formatSlotRange,
  invitePath,
  inviteText,
  parseDeepLink,
  playersText,
  quotaLine,
  undoWindowMs,
} from './bookingUtils';

const SETTINGS: PublicSettings = makeMe().settings;
const at = (hhmm: string) => Date.parse(`2026-12-11T${hhmm}:00+05:30`);
const iso = (hhmm: string) => `2026-12-11T${hhmm}:00+05:30`;

function slot(overrides: Partial<Slot> = {}): Slot {
  return {
    start: iso('16:00'),
    end: iso('17:00'),
    capacity: 4,
    booked_count: 2,
    spots_left: 2,
    state: 'open',
    is_mine: false,
    my_booking_id: null,
    block_reason: null,
    ...overrides,
  };
}

function booking(overrides: Partial<Booking> = {}): Booking {
  return {
    id: 'b-1',
    user_id: 'u-1',
    venue_id: 1,
    sport_id: 1,
    booking_date: '2026-12-11',
    start_time: iso('14:00'),
    end_time: iso('15:00'),
    status: 'CONFIRMED',
    spot_no: 1,
    cancellation_reason: null,
    no_show_at: null,
    created_at: iso('09:00'),
    booked_count: 3,
    capacity: 4,
    venue_name: 'Court 1',
    sport_name: 'Badminton',
    cancel_until: null,
    undo_until: null,
    ...overrides,
  };
}

describe('confirmLines (S06 pre-computed times)', () => {
  const quota = { limit: 2, remaining: 2, scope: 'per_sport', usedUp: false } as const;

  it('says when to arrive, until when cancelling is free, and how much quota it uses', () => {
    const lines = confirmLines({
      slot: slot(),
      settings: SETTINGS,
      serverNow: at('14:20'),
      quota,
      when: 'today',
    });
    expect(lines).toEqual({
      lastSpot: false,
      arrive: 'Arrive by 4:10 PM, or staff may give your spot to someone else.',
      cancel: 'Changed your mind? Cancel free until 3:30 PM.',
      quota: 'This uses 1 of your 2 bookings today.',
    });
  });

  it('only promises the last spot when exactly one is really left', () => {
    const last = slot({ state: 'last', booked_count: 3, spots_left: 1 });
    expect(
      confirmLines({ slot: last, settings: SETTINGS, serverNow: 0, quota, when: 'today' }).lastSpot,
    ).toBe(true);
    const whole = slot({ capacity: 1, booked_count: 0, spots_left: 1, state: 'open' });
    expect(
      confirmLines({ slot: whole, settings: SETTINGS, serverNow: 0, quota, when: 'today' })
        .lastSpot,
    ).toBe(false);
  });

  it('switches to walk-in wording once the game has started and the cutoff passed', () => {
    const lines = confirmLines({
      slot: slot({ start: iso('14:00'), end: iso('15:00') }),
      settings: SETTINGS,
      serverNow: at('14:20'),
      quota: { ...quota, limit: 1 },
      when: 'today',
    });
    expect(lines.arrive).toBe('This game has already started — go to the court straight away.');
    expect(lines.cancel).toBe('Tapped by mistake? You can undo it within 3 minutes.');
    expect(lines.quota).toBe('This uses your 1 booking today.');
  });

  it('says so when self-cancellation is turned off', () => {
    const lines = confirmLines({
      slot: slot(),
      settings: { ...SETTINGS, enable_self_cancellation: false },
      serverNow: at('14:20'),
      quota: null,
      when: 'today',
    });
    expect(lines.cancel).toMatch(/turned off/);
    expect(lines.quota).toBeNull();
  });
});

describe('cancelInfo (Rule 6 + grace while now < end_time)', () => {
  it('allows free cancellation until start − cutoff', () => {
    const info = cancelInfo(
      booking({ start_time: iso('17:00'), end_time: iso('18:00') }),
      SETTINGS,
      at('14:20'),
    );
    expect(info).toMatchObject({ canCancel: true, graceOnly: false, cancelUntil: at('16:30') });
  });

  it('closes after the cutoff when the booking is older than 3 minutes', () => {
    const info = cancelInfo(
      booking({ start_time: iso('14:30'), end_time: iso('15:30') }),
      SETTINGS,
      at('14:20'),
    );
    expect(info.canCancel).toBe(false);
  });

  it('keeps the 3-minute grace for a walk-in booking made mid-slot', () => {
    const walkIn = booking({ created_at: iso('14:19') });
    expect(cancelInfo(walkIn, SETTINGS, at('14:20'))).toMatchObject({
      canCancel: true,
      graceOnly: true,
    });
    expect(cancelInfo(walkIn, SETTINGS, at('14:23')).canCancel).toBe(false);
    expect(undoWindowMs(walkIn)).toBe(3 * 60_000);
  });

  it('never allows cancelling when self-cancellation is off', () => {
    const settings = { ...SETTINGS, enable_self_cancellation: false };
    expect(cancelInfo(booking({ created_at: iso('14:19') }), settings, at('14:20')).canCancel).toBe(
      false,
    );
  });
});

describe('deep link and wording helpers', () => {
  it('round-trips the Invite friends link, even when "+" arrives as a space', () => {
    const path = invitePath(1, 4, iso('17:00'));
    expect(path).toBe('/book?sport=1&venue=4&start=2026-12-11T17%3A00%3A00%2B05%3A30');
    const parsed = parseDeepLink(new URL(path, 'http://x').searchParams);
    expect(parsed).toMatchObject({ sportId: 1, venueId: 4, date: '2026-12-11' });
    const raw = parseDeepLink(
      new URLSearchParams('sport=1&venue=4&start=2026-12-11T17:00:00+05:30'),
    );
    expect(raw?.key).toBe(parsed?.key);
    expect(parseDeepLink(new URLSearchParams('sport=1&venue=4'))).toBeNull();
  });

  it('formats ranges, players and quota in plain words', () => {
    expect(formatSlotRange(iso('14:00'), iso('15:00'))).toBe('2:00 – 3:00 PM');
    expect(formatSlotRange(iso('11:00'), iso('12:00'))).toBe('11:00 AM – 12:00 PM');
    expect(playersText(3, 4, { withSpotsLeft: true })).toBe('You + 2 others · 1 spot left');
    expect(playersText(1, 4)).toBe('Just you so far');
    expect(quotaLine({ limit: 2, remaining: 2, scope: 'per_sport', usedUp: false }, 'today')).toBe(
      'You can book 2 more today',
    );
    expect(quotaLine({ limit: 2, remaining: 0, scope: 'per_sport', usedUp: true }, 'today')).toBe(
      "You've used your 2 bookings today",
    );
  });
});

describe('deep link parsing (#54 params)', () => {
  const parse = (query: string) => parseDeepLink(new URLSearchParams(query));

  it('accepts only integer ids and an ISO time with an offset', () => {
    expect(parse('sport=1&venue=4&start=2026-12-11T17:00:00%2B05:30')).not.toBeNull();
    expect(parse('sport=1&venue=4&start=2026-12-11T11:30:00Z')).not.toBeNull();
    expect(parse('sport=x&venue=4&start=2026-12-11T17:00:00%2B05:30')).toBeNull();
    expect(parse('sport=1&venue=4.5&start=2026-12-11T17:00:00%2B05:30')).toBeNull();
    expect(parse('sport=1&venue=1e2&start=2026-12-11T17:00:00%2B05:30')).toBeNull();
    expect(parse('sport=0&venue=4&start=2026-12-11T17:00:00%2B05:30')).toBeNull();
    expect(parse('sport=1&venue=-4&start=2026-12-11T17:00:00%2B05:30')).toBeNull();
    expect(parse('sport=1&venue=4&start=tomorrow')).toBeNull();
    expect(parse('sport=1&venue=4&start=2026-12-11')).toBeNull();
    expect(parse('sport=1&venue=4&start=2026-13-45T25:00:00%2B05:30')).toBeNull();
  });

  it('writes the share text the issue asks for', () => {
    expect(inviteText('Court 2', iso('17:00'))).toBe(
      'I booked Court 2 at 5:00 PM. Book your own spot:',
    );
  });
});

describe('undo countdown (undo_until)', () => {
  it('is 3 minutes from created_at when the server sends no undo_until', () => {
    expect(undoWindowMs(booking({ created_at: iso('14:19') }))).toBe(3 * 60_000);
  });

  it('is capped at the end of the slot', () => {
    expect(undoWindowMs(booking({ created_at: iso('14:59'), end_time: iso('15:00') }))).toBe(
      60_000,
    );
  });

  it('follows a server undo_until when there is one, and is never negative', () => {
    expect(undoWindowMs(booking({ created_at: iso('14:19'), undo_until: iso('14:20') }))).toBe(
      60_000,
    );
    expect(undoWindowMs(booking({ created_at: iso('14:19'), undo_until: iso('14:00') }))).toBe(0);
  });
});

describe('booking error table (error-handling.md)', () => {
  const court: CourtSlots = { venue_id: 1, name: 'Court 2', capacity: 2, slots: [] };
  const target = slot({ start: iso('17:00'), end: iso('18:00') });
  const fail = (code: string, status = 409, details?: unknown) =>
    new ApiError(status, code, 'server words', details);

  it('SLOT_FULL: "Sorry, that spot just went." and nothing else changes', () => {
    expect(bookingErrorNotice(fail('SLOT_FULL'), court, target)).toMatchObject({
      tone: 'warn',
      title: 'Sorry, that spot just went.',
    });
  });

  it('ALREADY_BOOKED_THIS_SLOT links to My bookings', () => {
    expect(bookingErrorNotice(fail('ALREADY_BOOKED_THIS_SLOT'), court, target)).toMatchObject({
      title: 'You already have a spot at this time.',
      myBookingsLink: true,
    });
  });

  it('QUOTA_EXCEEDED, INVALID_WINDOW and ACCOUNT_UNVERIFIED use the shared sentences', () => {
    expect(bookingErrorNotice(fail('QUOTA_EXCEEDED'), court, target)?.title).toBe(
      "You've used all your bookings for today.",
    );
    expect(bookingErrorNotice(fail('INVALID_WINDOW', 400), court, target)?.title).toBe(
      'That time can no longer be booked.',
    );
    expect(bookingErrorNotice(fail('ACCOUNT_UNVERIFIED', 403), court, target)?.title).toBe(
      'Your ID needs to be approved before you can book.',
    );
  });

  it('SLOT_UNAVAILABLE adds the block reason from details, or from the refreshed grid', () => {
    const withReason = bookingErrorNotice(
      new ApiError(409, 'SLOT_UNAVAILABLE', 'x', { block_reason: 'Practice' }),
      court,
      target,
    );
    expect(withReason?.title).toBe('This time is closed now.');
    expect(withReason?.text).toContain('“Practice”');

    const without = bookingErrorNotice(fail('SLOT_UNAVAILABLE'), court, target)!;
    expect(without.text).not.toContain('“');
    const grid = {
      date: '2026-12-11',
      server_time: iso('14:20'),
      sport_id: 1,
      venues: [
        { ...court, slots: [{ ...target, state: 'blocked' as const, block_reason: 'Net repair' }] },
      ],
    };
    expect(closedText(without, grid)).toContain('“Net repair”');
  });

  it('leaves network and server errors inside the sheet (no notice)', () => {
    expect(bookingErrorNotice(fail('SERVER_ERROR', 500), court, target)).toBeNull();
    expect(bookingErrorNotice(new Error('boom'), court, target)).toBeNull();
  });

  it('cancel: CANCELLATION_WINDOW_CLOSED says it is too late; others use the shared copy', () => {
    expect(cancelErrorMessage(fail('CANCELLATION_WINDOW_CLOSED', 400))).toBe(
      "It's too late to cancel this booking yourself.",
    );
    expect(cancelErrorMessage(fail('NOT_FOUND', 404))).toBe(
      "We couldn't find that. It may have been cancelled or removed.",
    );
    expect(cancelErrorMessage(fail('FEATURE_DISABLED', 403))).toBe(
      'This option is turned off by the sports office right now.',
    );
  });
});
