import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bookingIcs,
  downloadBookingIcs,
  foldLine,
  icsDateTime,
  icsText,
  ICS_FILE_NAME,
  type CalendarBooking,
} from './calendarFile';

const booking: CalendarBooking = {
  id: '6f1c2b3a-0000-4000-8000-000000000001',
  sport_name: 'Badminton',
  venue_name: 'Court 3',
  start_time: '2026-12-19T19:00:00+05:30',
  end_time: '2026-12-19T20:00:00+05:30',
};
const NOW = new Date('2026-12-19T12:34:56.789Z');

/** Unfold (RFC 5545 §3.1) and split into content lines. */
function contentLines(ics: string): string[] {
  return ics.replace(/\r\n /g, '').split('\r\n').slice(0, -1);
}

describe('bookingIcs', () => {
  it('writes one VEVENT in UTC with CRLF line endings', () => {
    const ics = bookingIcs(booking, 'University Centre, Level 1', NOW);
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(contentLines(ics)).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Ahmedabad University//Sports Booking//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      'UID:booking-6f1c2b3a-0000-4000-8000-000000000001@sports.ahduni.edu.in',
      'DTSTAMP:20261219T123456Z',
      'DTSTART:20261219T133000Z',
      'DTEND:20261219T143000Z',
      'SUMMARY:Badminton\\, Court 3',
      'LOCATION:University Centre\\, Level 1',
      'DESCRIPTION:Booked with Ahmedabad University Sports Booking. The whole court is yours.',
      'STATUS:CONFIRMED',
      'TRANSP:OPAQUE',
      'END:VEVENT',
      'END:VCALENDAR',
    ]);
  });

  it('never calls the University "AU": not in the file, not in its name', () => {
    const ics = bookingIcs(booking, 'University Centre, Level 1', NOW);
    for (const line of contentLines(ics)) expect(line).not.toMatch(/\bAU\b/);
    expect(ICS_FILE_NAME).toBe('ahmedabad-university-sports-booking.ics');
    expect(ICS_FILE_NAME).not.toMatch(/(^|[^a-z])au([^a-z]|$)/i);
  });

  it('leaves LOCATION out when the place is unknown', () => {
    expect(bookingIcs(booking, '', NOW)).not.toContain('LOCATION');
    expect(bookingIcs(booking, '   ', NOW)).not.toContain('LOCATION');
  });

  it('cannot be given extra lines or properties by a court name', () => {
    const evil: CalendarBooking = {
      ...booking,
      sport_name: 'Badminton\r\nATTACH:https://evil.example/x.exe',
      venue_name: 'Court 1;\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:Free food,\\',
    };
    const lines = contentLines(bookingIcs(evil, 'Hall\rX-ALARM:1', NOW));
    // Still exactly one event and no injected property lines.
    expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
    expect(lines.filter((l) => l === 'END:VEVENT')).toHaveLength(1);
    expect(lines.some((l) => l.startsWith('ATTACH') || l.startsWith('X-ALARM'))).toBe(false);
    expect(lines).toContain(
      'SUMMARY:Badminton\\nATTACH:https://evil.example/x.exe\\, Court 1\\;\\nEND:VEVENT\\nBEGIN:VEVENT\\nSUMMARY:Free food\\,\\\\',
    );
    expect(lines).toContain('LOCATION:Hall\\nX-ALARM:1');
  });

  it('keeps a hostile id out of the UID', () => {
    const ics = bookingIcs({ ...booking, id: 'x\r\nATTACH:evil@;,' }, '', NOW);
    expect(contentLines(ics)).toContain('UID:booking-xATTACHevil@sports.ahduni.edu.in');
    expect(bookingIcs({ ...booking, id: '!!!' }, '', NOW)).toContain(
      'UID:booking-unknown@sports.ahduni.edu.in',
    );
  });

  it('folds long lines at 75 octets and unfolds back to the same text', () => {
    const long = 'Court with a very long name '.repeat(6).trim();
    const ics = bookingIcs({ ...booking, venue_name: long }, '', NOW);
    for (const physical of ics.split('\r\n')) {
      expect(new TextEncoder().encode(physical).length).toBeLessThanOrEqual(75);
    }
    expect(contentLines(ics)).toContain(`SUMMARY:Badminton\\, ${long}`);
  });

  it('rejects a booking time that is not a date', () => {
    expect(() => bookingIcs({ ...booking, start_time: 'soon' }, '', NOW)).toThrow(RangeError);
  });
});

describe('icsText', () => {
  it('escapes backslash, semicolon, comma and line breaks', () => {
    expect(icsText('a\\b;c,d\ne\r\nf\rg')).toBe('a\\\\b\\;c\\,d\\ne\\nf\\ng');
  });

  it('drops other control characters', () => {
    expect(icsText('Court\u0000 1\u0007\t\u001b\u007f')).toBe('Court 1');
  });
});

describe('foldLine', () => {
  it('leaves short lines alone', () => {
    expect(foldLine('SUMMARY:Short')).toBe('SUMMARY:Short');
    const exact = 'X'.repeat(75);
    expect(foldLine(exact)).toBe(exact);
  });

  it('never splits a multi-byte character', () => {
    const line = `SUMMARY:${'é'.repeat(60)}`; // 8 + 120 octets
    const parts = foldLine(line).split('\r\n');
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
      expect(part).not.toContain('\uFFFD');
    }
    expect(parts.slice(1).every((p) => p.startsWith(' '))).toBe(true);
    expect(parts.map((p, i) => (i ? p.slice(1) : p)).join('')).toBe(line);
  });
});

describe('icsDateTime', () => {
  it('writes UTC without separators or milliseconds', () => {
    expect(icsDateTime('2026-12-31T23:30:00+05:30')).toBe('20261231T180000Z');
  });
});

describe('downloadBookingIcs', () => {
  afterEach(() => vi.restoreAllMocks());

  it('saves ahmedabad-university-sports-booking.ics through a temporary link and frees the URL', async () => {
    vi.useFakeTimers();
    const created: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob);
      return 'blob:ics';
    });
    const revoke = vi.fn();
    URL.revokeObjectURL = revoke;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    downloadBookingIcs(booking, 'University Centre, Level 1');

    expect(click).toHaveBeenCalledTimes(1);
    const link = click.mock.contexts[0] as HTMLAnchorElement;
    expect(link.download).toBe('ahmedabad-university-sports-booking.ics');
    expect(link.href).toBe('blob:ics');
    expect(link.isConnected).toBe(false);
    expect(created[0].type).toBe('text/calendar;charset=utf-8');
    expect(await created[0].text()).toContain('SUMMARY:Badminton\\, Court 3');
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:ics');
    vi.useRealTimers();
  });
});
