import { describe, expect, it } from 'vitest';
import {
  NUMERIC_RULES,
  NUMERIC_SETTINGS,
  parseSettingNumber,
  settingNumberError,
} from './numericRules';

describe('parseSettingNumber', () => {
  it.each([
    ['slot_duration_mins', '15', 15],
    ['slot_duration_mins', '240', 240],
    ['slot_duration_mins', '020', 20],
    ['advance_booking_days', '0', 0],
    ['advance_booking_days', '30', 30],
    ['default_daily_quota', '1', 1],
    ['default_daily_quota', '20', 20],
    ['max_courts_per_day', '1', 1],
    ['max_courts_per_day', '20', 20],
    ['walk_in_cutoff_mins', '0', 0],
    ['walk_in_cutoff_mins', '120', 120],
    ['self_cancel_cutoff_mins', '0', 0],
    ['self_cancel_cutoff_mins', '1440', 1440],
    ['expiry_reminder_days', '1', 1],
    ['expiry_reminder_days', '180', 180],
    ['verification_validity_months', '1', 1],
    ['verification_validity_months', '60', 60],
  ] as const)('accepts %s = %s', (key, text, value) => {
    expect(parseSettingNumber(key, text)).toEqual({ valid: true, value });
  });

  it.each([
    ['slot_duration_mins', '14'],
    ['slot_duration_mins', '245'],
    ['slot_duration_mins', '16'],
    ['slot_duration_mins', '2.5'],
    ['slot_duration_mins', '-5'],
    ['slot_duration_mins', '1e2'],
    ['slot_duration_mins', ' 60'],
    ['slot_duration_mins', ''],
    ['advance_booking_days', '-1'],
    ['advance_booking_days', '31'],
    ['advance_booking_days', '1.5'],
    ['default_daily_quota', '0'],
    ['default_daily_quota', '21'],
    ['walk_in_cutoff_mins', '121'],
    ['self_cancel_cutoff_mins', '1441'],
    ['expiry_reminder_days', '0'],
    ['expiry_reminder_days', '181'],
    ['verification_validity_months', '0'],
    ['verification_validity_months', '61'],
  ] as const)('rejects %s = %s', (key, text) => {
    expect(parseSettingNumber(key, text).valid).toBe(false);
  });

  it('only accepts the API choices for the block step', () => {
    for (const allowed of [5, 10, 15, 20, 30, 60]) {
      expect(parseSettingNumber('block_granularity_mins', String(allowed)).valid).toBe(true);
    }
    for (const rejected of ['0', '25', '45', '90']) {
      expect(parseSettingNumber('block_granularity_mins', rejected).valid).toBe(false);
    }
  });

  it('treats a blank courts-per-day limit as valid "no limit"', () => {
    expect(parseSettingNumber('max_courts_per_day', '')).toEqual({ valid: true, value: null });
    expect(parseSettingNumber('max_courts_per_day', '0').valid).toBe(false);
    expect(parseSettingNumber('max_courts_per_day', '21').valid).toBe(false);
  });

  it('does not accept a blank required box', () => {
    expect(parseSettingNumber('walk_in_cutoff_mins', '').valid).toBe(false);
  });

  it('gives every setting the API sentence as its error', () => {
    for (const key of NUMERIC_SETTINGS) {
      expect(settingNumberError(key, 'x')).toBe(NUMERIC_RULES[key].error);
    }
    expect(NUMERIC_RULES.slot_duration_mins).toMatchObject({ min: 15, max: 240, step: 5 });
  });
});
