import { describe, expect, it } from 'vitest';
import type { SlotGrid, SlotState } from '@/lib/api/types';
import { buildInviteUrl, matchInviteSlot, parseInviteParams } from './inviteLink';

const x = { sportId: 1, venueId: 3, start: '2026-12-11T17:00:00+05:30' };

describe('buildInviteUrl / parseInviteParams', () => {
  it('encodes + as %2B and round-trips', () => {
    const url = buildInviteUrl(x, 'https://app.example');
    expect(url).toBe(
      'https://app.example/book?sport=1&venue=3&start=2026-12-11T17%3A00%3A00%2B05%3A30',
    );
    expect(parseInviteParams(new URL(url).search)).toEqual({ ...x, date: '2026-12-11' });
  });

  it('accepts a mangled + (space)', () => {
    expect(parseInviteParams('?sport=1&venue=3&start=2026-12-11T17:00:00 05:30')).toMatchObject({
      start: x.start,
    });
  });

  it('accepts Z and +00:00 as the same instant, date in IST', () => {
    const a = parseInviteParams('?sport=1&venue=3&start=2026-12-11T11:30:00Z');
    const b = parseInviteParams('?sport=1&venue=3&start=2026-12-11T11:30:00%2B00:00');
    expect(a).toMatchObject({ date: '2026-12-11' });
    expect(Date.parse((a as { start: string }).start)).toBe(Date.parse(x.start));
    expect(b).toMatchObject({ date: '2026-12-11' });
    expect(parseInviteParams('?sport=1&venue=3&start=2026-12-11T20:00:00Z')).toMatchObject({
      date: '2026-12-12',
    });
  });

  it.each([
    '',
    '?sport=abc&venue=3&start=2026-12-11T17:00:00%2B05:30',
    '?sport=1&venue=3',
    '?sport=1&venue=3&start=2026-13-40',
    '?sport=0&venue=3&start=2026-12-11T17:00:00%2B05:30',
    '?sport=-1&venue=3&start=2026-12-11T17:00:00%2B05:30',
    '?sport=1.5&venue=3&start=2026-12-11T17:00:00%2B05:30',
    '?sport=1&venue=&start=2026-12-11T17:00:00%2B05:30',
    '?sport=1&venue=3&start=2026-12-11T17:00:00',
    '?sport=1&venue=3&start=2026-02-31T17:00:00%2B05:30',
    '?sport=1&venue=3&start=2026-12-11T25:00:00%2B05:30',
    '?sport=1&venue=3&start=2026-12-11',
  ])('rejects %s', (q) => expect(parseInviteParams(q)).toEqual({ error: 'invalid' }));
});

function grid(state: SlotState): SlotGrid {
  return {
    date: '2026-12-11',
    server_time: '2026-12-11T10:00:00+05:30',
    sport_id: 1,
    venues: [
      {
        venue_id: 3,
        name: 'Court 1',
        capacity: 4,
        slots: [
          {
            start: x.start,
            end: '2026-12-11T18:00:00+05:30',
            capacity: 4,
            booked_count: 0,
            spots_left: 4,
            state,
            is_mine: false,
            my_booking_id: null,
            block_reason: null,
          },
        ],
      },
    ],
  };
}

describe('matchInviteSlot', () => {
  it('matches by instant, not string', () => {
    expect(matchInviteSlot(grid('open'), 3, '2026-12-11T11:30:00Z')).toHaveProperty('slot');
    expect(matchInviteSlot(grid('last'), 3, x.start)).toHaveProperty('slot');
  });
  it.each(['past', 'full', 'mine', 'blocked', 'limit'] as const)('reports %s', (s) =>
    expect(matchInviteSlot(grid(s), 3, x.start)).toEqual({ reason: s }),
  );
  it('not_found for a missing court or time', () => {
    expect(matchInviteSlot(grid('open'), 9, x.start)).toEqual({ reason: 'not_found' });
    expect(matchInviteSlot(grid('open'), 3, '2026-12-11T18:00:00+05:30')).toEqual({
      reason: 'not_found',
    });
  });
});
