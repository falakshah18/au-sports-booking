/**
 * "How booking works" (S12) as plain sentences built from the live settings — never hard-coded
 * numbers. Sources: `me.settings` (GET /me), the daily limits from GET /me/quota/today and the
 * per-sport booking lengths from GET /sports.
 */
import type { BookableSport, PublicSettings, Quota } from '@/lib/api/types';
import { formatTime, istDateTime } from '@/lib/time';

export type RuleId = 'quota' | 'courts' | 'duration' | 'hours' | 'cancel' | 'whole-court';

export interface BookingRule {
  /** Unique key. */
  key: string;
  id: RuleId;
  text: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const clock = (hhmm: string) => formatTime(istDateTime('2026-01-01', hhmm));

function quotaRule(settings: PublicSettings, quota: Quota | undefined): BookingRule | null {
  if (!quota || quota.sports.length === 0) return null;
  const limits = [...new Set(quota.sports.map((s) => s.limit))];
  let text: string;
  if (limits.length === 1) {
    const each = plural(limits[0], 'booking');
    if (settings.quota_scope === 'per_court') text = `Up to ${each} a day on each court`;
    else if (quota.sports.length > 1) text = `Up to ${each} a day for each sport`;
    else text = `Up to ${each} a day`;
  } else {
    const per = quota.sports.map((s) => `${s.sport_name} ${s.limit}`).join(', ');
    text =
      settings.quota_scope === 'per_court'
        ? `Bookings a day on each court: ${per}`
        : `Bookings a day: ${per}`;
  }
  return { key: 'quota', id: 'quota', text };
}

function durationRule(settings: PublicSettings, sports: BookableSport[] | undefined): BookingRule {
  const base = settings.slot_duration_mins;
  const different = (sports ?? []).filter(
    (s) => s.slot_duration_override !== null && s.slot_duration_override !== base,
  );
  const extra = different.length
    ? ` (${different.map((s) => `${s.name}: ${s.slot_duration_override} minutes`).join(', ')})`
    : '';
  return { key: 'duration', id: 'duration', text: `Each booking is ${base} minutes${extra}` };
}

function hoursRule(settings: PublicSettings): BookingRule {
  const days = settings.advance_booking_days;
  const window = days === 0 ? 'book for today only' : `book up to ${plural(days, 'day')} ahead`;
  return {
    key: 'hours',
    id: 'hours',
    text: `Open ${clock(settings.opening_time)} – ${clock(settings.closing_time)}, ${window}`,
  };
}

function cancelRule(settings: PublicSettings): BookingRule {
  let text: string;
  if (!settings.enable_self_cancellation) text = 'To cancel a booking, ask the sports office';
  else if (settings.self_cancel_cutoff_mins === 0) text = 'Cancel free any time before the start';
  else text = `Cancel free up to ${settings.self_cancel_cutoff_mins} min before`;
  return { key: 'cancel', id: 'cancel', text };
}

/** One booking is one whole court for the student and their group. */
const WHOLE_COURT_RULE: BookingRule = {
  key: 'whole-court',
  id: 'whole-court',
  text: 'You book the whole court for your group, then invite your friends',
};

export function bookingRules({
  settings,
  quota,
  sports,
}: {
  settings: PublicSettings;
  quota?: Quota;
  sports?: BookableSport[];
}): BookingRule[] {
  const rules: Array<BookingRule | null> = [
    quotaRule(settings, quota),
    settings.max_courts_per_day !== null
      ? {
          key: 'courts',
          id: 'courts',
          text: `Up to ${plural(settings.max_courts_per_day, 'different court')} a day`,
        }
      : null,
    durationRule(settings, sports),
    cancelRule(settings),
    WHOLE_COURT_RULE,
    hoursRule(settings),
  ];
  return rules.filter((rule): rule is BookingRule => rule !== null);
}

/**
 * The BOOKINGS row on Profile (AU Native, SPEC §4.9): "2 a day, up to 3 days ahead", from the
 * daily limit (GET /me/quota/today) and `advance_booking_days`. While the limits load, or when
 * they differ by sport, only the booking window is given ("Up to 3 days ahead"); the full rules
 * are listed under "How booking works".
 */
export function bookingsSummary(settings: PublicSettings, quota: Quota | undefined): string {
  const days = settings.advance_booking_days;
  const window = days === 0 ? 'today only' : `up to ${plural(days, 'day')} ahead`;
  const limits = [...new Set((quota?.sports ?? []).map((s) => s.limit))];
  if (limits.length !== 1) return window.charAt(0).toUpperCase() + window.slice(1);
  const each = settings.quota_scope === 'per_court' ? ' on each court' : '';
  return `${limits[0]} a day${each}, ${window}`;
}
