import { VALIDITY_MAX, VALIDITY_MIN, VALIDITY_RANGE_ERROR } from './validityMonths';

/** A whole-number Booking rule edited via a box (`PillNumber` or `PillStepper`). */
export type NumberRuleKey =
  | 'slot_duration_mins'
  | 'advance_booking_days'
  | 'default_daily_quota'
  | 'max_courts_per_day'
  | 'walk_in_cutoff_mins'
  | 'self_cancel_cutoff_mins'
  | 'verification_validity_months'
  | 'expiry_reminder_days';

export interface NumberRuleSpec {
  min: number;
  max: number;
  step?: number;
  nullable?: boolean;
  error: string;
}

/** Limits matching backend `settings_rules.INT_RULES` (with 15-minute steps for booking length). */
export const NUMBER_RULES: Record<NumberRuleKey, NumberRuleSpec> = {
  slot_duration_mins: {
    min: 15,
    max: 240,
    step: 15,
    error: 'Each booking must last 15 to 240 minutes, in 15-minute steps.',
  },
  advance_booking_days: {
    min: 0,
    max: 30,
    error: 'Students can book 0 to 30 days ahead.',
  },
  default_daily_quota: {
    min: 1,
    max: 20,
    error: 'Daily limit must be 1 to 20 bookings.',
  },
  max_courts_per_day: {
    min: 1,
    max: 20,
    nullable: true,
    error: 'Different courts per day must be blank or 1 to 20.',
  },
  walk_in_cutoff_mins: {
    min: 0,
    max: 120,
    error: 'Late booking cutoff must be 0 to 120 minutes.',
  },
  self_cancel_cutoff_mins: {
    min: 0,
    max: 1440,
    error: 'Free cancelling cutoff must be 0 to 1440 minutes.',
  },
  verification_validity_months: {
    min: VALIDITY_MIN,
    max: VALIDITY_MAX,
    error: VALIDITY_RANGE_ERROR,
  },
  expiry_reminder_days: {
    min: 1,
    max: 180,
    error: 'Reminder must be 1 to 180 days before access ends.',
  },
};

export const NUMBER_RULE_KEYS = Object.keys(NUMBER_RULES) as NumberRuleKey[];

/**
 * Parses text typed into a Booking rules number box.
 * Returns `undefined` when invalid; returns `null` when a nullable rule is left blank.
 */
export function parseNumberRule(key: NumberRuleKey, text: string): number | null | undefined {
  const spec = NUMBER_RULES[key];
  if (spec.nullable && text === '') return null;
  if (!/^\d{1,5}$/.test(text)) return undefined;
  const value = Number(text);
  if (value < spec.min || value > spec.max) return undefined;
  if (spec.step && value % spec.step !== 0) return undefined;
  return value;
}

/**
 * Steps a Booking rules value by `step` while keeping the result clamped to `[min, max]`.
 * If current text is blank or off-step, snaps onto the nearest step toward the requested direction.
 */
export function stepNumberRule(
  key: NumberRuleKey,
  text: string,
  direction: -1 | 1,
  fallback: number,
): number {
  const spec = NUMBER_RULES[key];
  const step = spec.step ?? 1;
  const parsed = /^\d{1,5}$/.test(text) ? Number(text) : fallback;
  const onStep = parsed % step === 0;
  const next =
    direction === 1
      ? onStep
        ? parsed + step
        : Math.ceil(parsed / step) * step
      : onStep
        ? parsed - step
        : Math.floor(parsed / step) * step;
  return Math.min(spec.max, Math.max(spec.min, next));
}
