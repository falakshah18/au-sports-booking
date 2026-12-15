import { describe, expect, it } from 'vitest';
import type { RosterPlayer, RosterSlot, TodayBoard } from '@/lib/api/types';
import { applyNoShow, withPendingOverrides } from './queries';

const at = (hhmm: string) => `2026-12-11T${hhmm}:00+05:30`;

function player(id: string, status: RosterPlayer['status'] = 'CONFIRMED'): RosterPlayer {
  return {
    booking_id: id,
    user_id: `u-${id}`,
    full_name: `Player ${id}`,
    initials: 'P',
    email: `${id}@ahduni.edu.in`,
    program: null,
    admission_year: 2024,
    graduation_year: null,
    spot_no: 1,
    status,
    no_show_at: status === 'NO_SHOW' ? at('14:15') : null,
    no_show_by_name: null,
    created_at: at('09:00'),
  };
}

function board(players: RosterPlayer[]): TodayBoard {
  const booked = players.filter((p) => p.status === 'CONFIRMED').length;
  const slot: RosterSlot = {
    start: at('14:00'),
    end: at('15:00'),
    capacity: 4,
    booked_count: booked,
    spots_left: 4 - booked,
    no_show_count: players.length - booked,
    block_reason: null,
    no_show_allowed_from: at('14:10'),
    is_now: true,
    is_past: false,
    outside_hours: false,
    players,
  };
  return {
    date: '2026-12-11',
    server_time: at('14:20'),
    now_slot_start: at('14:00'),
    venues: [
      {
        venue_id: 1,
        venue_name: 'Court 1',
        sport_id: 1,
        sport_name: 'Badminton',
        capacity: 4,
        is_active: true,
        slots: [slot],
      },
    ],
  };
}

const slotOf = (b: TodayBoard) => b.venues[0].slots[0];

describe('applyNoShow (the optimistic update)', () => {
  it('moves one player and the counts, and is idempotent', () => {
    const start = board([player('a'), player('b'), player('c')]);
    const once = applyNoShow(start, 'a', true);
    expect(slotOf(once)).toMatchObject({ booked_count: 2, spots_left: 2, no_show_count: 1 });
    expect(slotOf(once).players[0].status).toBe('NO_SHOW');
    // Applying it again (a poll that already has the change) must not count the player twice.
    expect(slotOf(applyNoShow(once, 'a', true))).toMatchObject({
      booked_count: 2,
      spots_left: 2,
      no_show_count: 1,
    });
    const undone = applyNoShow(once, 'a', false);
    expect(slotOf(undone)).toMatchObject({ booked_count: 3, spots_left: 1, no_show_count: 0 });
    expect(slotOf(applyNoShow(undone, 'a', false))).toMatchObject({
      booked_count: 3,
      no_show_count: 0,
    });
    expect(applyNoShow(start, 'nobody', true)).toEqual(start);
  });

  it('an optimistic undo into an over-full slot never shows below zero spots (the API answers SLOT_FULL)', () => {
    const full = board([
      player('a', 'NO_SHOW'),
      player('b'),
      player('c'),
      player('d'),
      player('e'),
    ]);
    const undone = applyNoShow(full, 'a', false);
    expect(slotOf(undone)).toMatchObject({ booked_count: 5, spots_left: 0, no_show_count: 0 });
  });
});

describe('withPendingOverrides (a poll lands while a no-show is still on its way)', () => {
  it('keeps the change the server may not have saved yet, and leaves cancels to the refetch', () => {
    const fresh = board([player('a'), player('b'), player('c')]);
    const patched = withPendingOverrides(fresh, [
      { bookingId: 'a', action: 'NO_SHOW' },
      { bookingId: 'b', action: 'CANCEL', reason: 'Court needs repair' },
      undefined,
    ]);
    expect(slotOf(patched).players.map((p) => p.status)).toEqual([
      'NO_SHOW',
      'CONFIRMED',
      'CONFIRMED',
    ]);
    expect(slotOf(patched)).toMatchObject({ booked_count: 2, no_show_count: 1 });
    // The server already saved it: nothing is counted twice.
    const saved = board([player('a', 'NO_SHOW'), player('b'), player('c')]);
    expect(withPendingOverrides(saved, [{ bookingId: 'a', action: 'NO_SHOW' }])).toEqual(saved);
    expect(withPendingOverrides(fresh, [])).toBe(fresh);
  });
});
