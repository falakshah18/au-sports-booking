import { describe, expect, it } from 'vitest';
import {
  firstName,
  inviteCardAlt,
  inviteCardModel,
  inviteFileName,
  inviteMessage,
  renderInviteCard,
  type InviteBooking,
  type InviteCardModel,
} from './inviteCard';

const booking: InviteBooking = {
  sport_name: 'Badminton',
  venue_name: 'Court 2',
  start_time: '2026-12-11T17:00:00+05:30',
  end_time: '2026-12-11T18:00:00+05:30',
};

const model: InviteCardModel = {
  sport: 'Badminton',
  court: 'Court 2',
  day: 'Friday 11 December',
  time: '5:00 – 6:00 PM',
  host: 'Ananya',
};

describe('firstName', () => {
  it.each([
    ['Ananya Iyer', 'Ananya'],
    ['  Meher   Shah  ', 'Meher'],
    ['Cher', 'Cher'],
    ['Ravi\tKumar', 'Ravi'],
    ['', null],
    ['   ', null],
    [null, null],
    [undefined, null],
  ])('%j → %j', (input, expected) => {
    expect(firstName(input)).toBe(expected);
  });
});

describe('inviteCardModel', () => {
  it('writes the day out (IST), the time range and the host first name', () => {
    expect(inviteCardModel(booking, 'Ananya Iyer')).toEqual(model);
  });

  it('has no host when the name is unknown', () => {
    expect(inviteCardModel(booking).host).toBeNull();
    expect(inviteCardModel(booking, null).host).toBeNull();
    expect(inviteCardModel(booking, '  ').host).toBeNull();
  });

  it('uses the IST day and time even when the start comes in UTC', () => {
    // 19:00 UTC on 10 Dec is 12:30 AM on Friday 11 Dec in Ahmedabad.
    const utc = inviteCardModel({
      ...booking,
      start_time: '2026-12-10T19:00:00Z',
      end_time: '2026-12-10T20:00:00Z',
    });
    expect(utc.day).toBe('Friday 11 December');
    expect(utc.time).toBe('12:30 – 1:30 AM');
  });

  it('never says "today" or "tomorrow": friends may read it on another day', () => {
    const ahead = inviteCardModel({
      ...booking,
      start_time: '2026-12-14T08:00:00+05:30',
      end_time: '2026-12-14T09:00:00+05:30',
    });
    expect(ahead.day).toBe('Monday 14 December');
    expect(JSON.stringify(ahead)).not.toMatch(/today|tomorrow/i);
  });

  it('writes a range across noon with both halves of the day', () => {
    expect(
      inviteCardModel({
        ...booking,
        start_time: '2026-12-11T11:00:00+05:30',
        end_time: '2026-12-11T12:00:00+05:30',
      }).time,
    ).toBe('11:00 AM – 12:00 PM');
  });
});

describe('inviteMessage', () => {
  it('names the sport, court, day and time, with no link', () => {
    const message = inviteMessage(model);
    expect(message).toBe(
      "Let's play Badminton! I've booked Court 2 for Friday 11 December, 5:00 – 6:00 PM. See you there.",
    );
    expect(message).not.toMatch(/https?:|\/book|www\.|\?sport=/);
  });

  it('does not change with the host (the message is in their own voice)', () => {
    expect(inviteMessage({ ...model, host: null })).toBe(inviteMessage(model));
  });
});

describe('inviteCardAlt', () => {
  it('describes the card, with the host first name', () => {
    expect(inviteCardAlt(model)).toBe(
      'Invite card: Badminton, Court 2, Friday 11 December, 5:00 – 6:00 PM. Ananya booked the whole court.',
    );
  });

  it('still reads well without a host', () => {
    expect(inviteCardAlt({ ...model, host: null })).toBe(
      'Invite card: Badminton, Court 2, Friday 11 December, 5:00 – 6:00 PM. Booked the whole court.',
    );
  });
});

describe('inviteFileName', () => {
  it('is a lowercase slug of sport, court and day', () => {
    expect(inviteFileName(model)).toBe('badminton-court-2-friday-11-december.png');
  });

  it('keeps only safe characters for hostile names', () => {
    const name = inviteFileName({
      ...model,
      sport: '<script>alert(1)</script>',
      court: '../../etc/passwd; rm -rf /',
    });
    expect(name).toMatch(/^[a-z0-9-]+\.png$/);
    expect(name).not.toMatch(/\.\.|\/|\\|<|>|;|^-|-\.png$/);
    expect(name).toBe('script-alert-1-script-etc-passwd-rm-rf-friday-11-december.png');
  });

  it('falls back to "invite.png" when nothing safe is left', () => {
    expect(inviteFileName({ ...model, sport: 'बैडमिंटन', court: '—', day: '' })).toBe('invite.png');
  });
});

describe('renderInviteCard', () => {
  it('returns null when the canvas cannot draw (jsdom)', async () => {
    await expect(renderInviteCard(model)).resolves.toBeNull();
  });
});
