/**
 * "Add to calendar" on "You're in!" (handoff SPEC §4.7): an iCalendar (RFC 5545) file for one
 * booking, built in the browser with no library. Times are written in UTC (`…Z`) so every
 * calendar app places them right whatever its own time zone. Text that came from the server
 * (sport, court, place) is escaped and stripped of control characters, so a court name with a
 * newline or a semicolon can't add lines or properties to the file.
 */
import { downloadFile } from './invite';

export interface CalendarBooking {
  id: string;
  sport_name: string;
  venue_name: string;
  start_time: string;
  end_time: string;
}

/** The name the student sees in their downloads: the University is never "AU" (owner, 22 Dec). */
export const ICS_FILE_NAME = 'ahmedabad-university-sports-booking.ics';
const CRLF = '\r\n';
const MAX_OCTETS = 75;
const encoder = new TextEncoder();

/** RFC 5545 §3.3.5 UTC date-time: 20261219T133000Z. */
export function icsDateTime(value: string | number | Date): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Invalid booking time: ${String(value)}`);
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/**
 * RFC 5545 §3.3.11 TEXT: backslash, semicolon and comma get a backslash, line breaks become
 * `\n`, and other control characters (not allowed in a content line) are dropped.
 */
export function icsText(value: string): string {
  return (
    value
      .replace(/\r\n|\r|\n/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\n/g, '\\n')
  );
}

/**
 * RFC 5545 §3.1: lines longer than 75 octets (UTF-8) are folded with CRLF + one space. A
 * character is never split across lines.
 */
export function foldLine(line: string): string {
  const out: string[] = [];
  let current = '';
  let octets = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    // Continuation lines start with a space, which counts towards their 75 octets.
    if (octets + size > MAX_OCTETS) {
      out.push(current);
      current = ' ';
      octets = 1;
    }
    current += char;
    octets += size;
  }
  out.push(current);
  return out.join(CRLF);
}

/** A UID that is safe and stable for the booking: "booking-<id>@sports.ahduni.edu.in". */
function uidFor(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9-]/g, '');
  return `booking-${safe || 'unknown'}@sports.ahduni.edu.in`;
}

/** The .ics text for one booking. `where` is the place ("University Centre, Level 1") or ''. */
export function bookingIcs(
  booking: CalendarBooking,
  where: string,
  now: Date = new Date(),
): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Ahmedabad University//Sports Booking//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uidFor(booking.id)}`,
    `DTSTAMP:${icsDateTime(now)}`,
    `DTSTART:${icsDateTime(booking.start_time)}`,
    `DTEND:${icsDateTime(booking.end_time)}`,
    `SUMMARY:${icsText(`${booking.sport_name}, ${booking.venue_name}`)}`,
    ...(where.trim() ? [`LOCATION:${icsText(where.trim())}`] : []),
    `DESCRIPTION:${icsText(
      'Booked with Ahmedabad University Sports Booking. The whole court is yours.',
    )}`,
    'STATUS:CONFIRMED',
    'TRANSP:OPAQUE',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(foldLine).join(CRLF) + CRLF;
}

/** Saves the booking as `ahmedabad-university-sports-booking.ics` through a temporary link. */
export function downloadBookingIcs(booking: CalendarBooking, where: string): void {
  const file = new File([bookingIcs(booking, where)], ICS_FILE_NAME, {
    type: 'text/calendar;charset=utf-8',
  });
  downloadFile(file);
}
