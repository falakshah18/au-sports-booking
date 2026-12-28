/**
 * The number boxes on Booking rules, with the same bounds and messages as the API
 * (`backend/app/services/settings_rules.py`, `INT_RULES` / `SETTING_MESSAGES`).
 *
 * A box keeps its text as typed, so a number can be cleared and typed again. `parseSettingNumber`
 * says whether the text is a whole number the API accepts; `null` is a valid value only for the
 * settings that may have no limit (`max_courts_per_day`).
 */
export const NUMERIC_SETTINGS = [
  'slot_duration_mins',
  'advance_booking_days',
  'default_daily_quota',
  'max_courts_per_day',
  'walk_in_cutoff_mins',
  'self_cancel_cutoff_mins',
  'expiry_reminder_days',
  'block_granularity_mins',
  'verification_validity_months',
] as const;

export type NumericSettingKey = (typeof NUMERIC_SETTINGS)[number];

export interface NumericRule {
  min: number;
  max: number;
  /** Values must be in steps of this number from `min` (one, unless the API says otherwise). */
  step: number;
  /** When present, only these values are accepted (the API's `choices`). */
  choices?: readonly number[];
  /** Empty text is valid and means "no limit". */
  nullable?: boolean;
  /** The API's `field_errors` sentence for this setting. */
  error: string;
}

export const NUMERIC_RULES: Record<NumericSettingKey, NumericRule> = {
  slot_duration_mins: {
    min: 15,
    max: 240,
    step: 5,
    error: 'A booking must last 15 to 240 minutes, in steps of 5.',
  },
  advance_booking_days: {
    min: 0,
    max: 30,
    step: 1,
    error: 'Students can book 0 to 30 days ahead.',
  },
  default_daily_quota: {
    min: 1,
    max: 20,
    step: 1,
    error: 'Each student can book 1 to 20 times a day.',
  },
  max_courts_per_day: {
    min: 1,
    max: 20,
    step: 1,
    nullable: true,
    error: 'The courts-per-day limit must be 1 to 20, or no limit.',
  },
  walk_in_cutoff_mins: {
    min: 0,
    max: 120,
    step: 1,
    error: 'The late booking cutoff must be 0 to 120 minutes.',
  },
  self_cancel_cutoff_mins: {
    min: 0,
    max: 1440,
    step: 1,
    error: 'The cancel cutoff must be 0 to 1440 minutes before the start.',
  },
  expiry_reminder_days: {
    min: 1,
    max: 180,
    step: 1,
    error: 'The renewal reminder can go 1 to 180 days before access ends.',
  },
  block_granularity_mins: {
    min: 5,
    max: 60,
    step: 1,
    choices: [5, 10, 15, 20, 30, 60],
    error: 'Block times can step by 5, 10, 15, 20, 30 or 60 minutes.',
  },
  verification_validity_months: {
    min: 1,
    max: 60,
    step: 1,
    error: 'Approved access must last 1 to 60 months.',
  },
};

export const isNumericSettingKey = (key: string): key is NumericSettingKey =>
  (NUMERIC_SETTINGS as readonly string[]).includes(key);

export interface ParsedSettingNumber {
  valid: boolean;
  /** The number to save, or `null` for "no limit"; both are `null` when the text is invalid. */
  value: number | null;
}

/**
 * Reads a number box. Only digits are accepted (no sign, fraction, exponent or spaces); leading
 * zeros are read as the number. A blank box is valid only for a nullable setting.
 */
export function parseSettingNumber(key: NumericSettingKey, text: string): ParsedSettingNumber {
  const rule = NUMERIC_RULES[key];
  if (text === '') return { valid: rule.nullable === true, value: null };
  if (!/^\d+$/.test(text)) return { valid: false, value: null };
  const number = Number(text);
  if (!Number.isSafeInteger(number)) return { valid: false, value: null };
  if (rule.choices) {
    return { valid: rule.choices.includes(number), value: number };
  }
  const inRange = number >= rule.min && number <= rule.max;
  const onStep = (number - rule.min) % rule.step === 0;
  return { valid: inRange && onStep, value: number };
}

/** The inline sentence for a box that is not a validly typed number, or `undefined`. */
export function settingNumberError(key: NumericSettingKey, text: string): string | undefined {
  return parseSettingNumber(key, text).valid ? undefined : NUMERIC_RULES[key].error;
}
