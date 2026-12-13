import { describe, expect, it } from 'vitest';
import type { CourtSlots, Slot, SlotGrid, SlotState } from '@/lib/api/types';
import { invitePath, LINK_GONE, linkNotice, parseDeepLink } from './bookingUtils';
import { buildInviteUrl, INVITE_MISS_COPY, matchInviteSlot, parseInviteParams } from './inviteLink';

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

/* ── Audit of #230: one parser, one copy, as the page uses them ─────────────────────────── */

describe('parseInviteParams agrees with the parser /book uses (parseDeepLink)', () => {
  const corpus = [
    '?sport=1&venue=3&start=2026-12-11T17:00:00%2B05:30',
    '?sport=1&venue=3&start=2026-12-11T17:00%2B05:30', // no seconds (still ISO 8601)
    '?sport=1&venue=3&start=2026-12-11T17:00:00%2B0530', // basic-format offset
    '?sport=1&venue=3&start=2026-12-11T17:00:00 0530', // basic offset, "+" mangled
    '?sport=01&venue=3&start=2026-12-11T17:00:00Z', // leading zero
    '?sport=1234567890&venue=3&start=2026-12-11T17:00:00Z', // 10 digits
    '?sport=9999999999&venue=3&start=2026-12-11T17:00:00Z', // past PostgreSQL INTEGER
    '?sport=1&venue=3&start=2026-12-11T17:00:00.123456%2B05:30',
    '?sport=1&venue=3&start=2026-12-11t17:00:00z',
    '?sport=1&venue=3&start=2026-12-11T17:00:00%2B25:00',
    '?sport=1&venue=3&start=2026-12-11T17:00:00-00:00',
    '?sport=1&sport=2&venue=3&venue=4&start=2026-12-11T17:00:00Z',
    '?sport=1&venue=3&start=2026-12-11T23:59:59%2B05:30',
    '?sport=1&venue=3&start=2026-12-11T18:30:00Z', // 00:00 IST the next day
    '?sport=1&venue=3&start=2028-02-29T17:00:00Z',
    '?sport=1&venue=3&start=2026-02-29T17:00:00Z',
    '?sport=1&venue=3&start=%20%202026-12-11T17:00:00Z%20',
    `?sport=1&venue=3&start=${'9'.repeat(5000)}`,
    '?sport=1&venue=3&start=2026-12-11T17:00:00Z%00',
    'sport=1&venue=3&start=2026-12-11T17:00:00Z', // no leading "?"
  ];

  it.each(corpus)('%s', (query) => {
    const link = parseDeepLink(new URLSearchParams(query));
    const expected = link
      ? { sportId: link.sportId, venueId: link.venueId, start: link.start, date: link.date }
      : { error: 'invalid' };
    expect(parseInviteParams(query)).toEqual(expected);
  });
});

describe('the copy for each reason is the copy /book shows', () => {
  const court: CourtSlots = grid('open').venues[0];
  const slotIn = (state: SlotState): Slot => ({ ...court.slots[0], state });

  it.each(['past', 'full', 'mine', 'blocked', 'limit'] as const)('%s', (state) => {
    expect(INVITE_MISS_COPY[state]).toBe(linkNotice(court, slotIn(state), null)?.title);
  });

  it('a link to a time that is not on the grid says the time is gone', () => {
    expect(INVITE_MISS_COPY.not_found).toBe(LINK_GONE);
  });
});

describe('buildInviteUrl is the link Invite friends shares', () => {
  it.each([
    [1, 3, '2026-12-11T17:00:00+05:30'],
    [12, 400, '2026-12-11T11:30:00Z'],
    [999999999, 1, '2026-12-31T23:59:59-05:00'], // the largest id a link carries (9 digits)
  ])('%i / %i / %s', (sportId, venueId, start) => {
    const url = buildInviteUrl({ sportId, venueId, start }, 'https://sports.example');
    expect(url).toBe(`https://sports.example${invitePath(sportId, venueId, start)}`);
    expect(url).not.toContain('+');
    expect(parseInviteParams(new URL(url).search)).toMatchObject({ sportId, venueId, start });
  });

  it('carries only the sport, the court and the start (never who invited)', () => {
    const url = new URL(buildInviteUrl(x, 'https://sports.example'));
    expect([...url.searchParams.keys()]).toEqual(['sport', 'venue', 'start']);
  });
});
