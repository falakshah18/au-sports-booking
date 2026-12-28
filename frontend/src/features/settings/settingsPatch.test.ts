import { describe, expect, it } from 'vitest';
import type { Settings } from '@/lib/api/types';
import { changedSettings, editsLeftAfterSave } from './settingsPatch';

const server = {
  opening_time: '08:00',
  walk_in_cutoff_mins: 10,
  max_courts_per_day: null,
  quota_scope: 'per_sport',
  verification_validity_months: 6,
} as Settings;

describe('changedSettings', () => {
  it('sends only the keys that differ from the saved rules', () => {
    expect(
      changedSettings(server, {
        opening_time: '08:00',
        walk_in_cutoff_mins: 15,
        quota_scope: 'per_sport',
        verification_validity_months: 12,
      }),
    ).toEqual({ walk_in_cutoff_mins: 15, verification_validity_months: 12 });
  });

  it('sends nothing when an edit was put back, and keeps null as a real value', () => {
    expect(changedSettings(server, { walk_in_cutoff_mins: 10, max_courts_per_day: null })).toEqual(
      {},
    );
    expect(changedSettings(server, { max_courts_per_day: 3 })).toEqual({ max_courts_per_day: 3 });
  });

  it('keeps an invalid number box as a change even when the saved value is null', () => {
    // JSON.stringify(NaN) is "null": without the explicit check this edit looked unchanged and
    // the invalid box lost its Save bar.
    expect(changedSettings(server, { max_courts_per_day: Number.NaN })).toEqual({
      max_courts_per_day: Number.NaN,
    });
  });
});

/* Review of #354, 23 Dec 2026 (H2): a rule changed while a save was on its way is not lost. */
describe('editsLeftAfterSave', () => {
  const saved: Settings = { ...server, walk_in_cutoff_mins: 15 };

  it('drops the rules that still hold what was sent', () => {
    expect(
      editsLeftAfterSave({ walk_in_cutoff_mins: 15 }, { walk_in_cutoff_mins: 15 }, saved),
    ).toEqual({});
  });

  it('keeps a rule changed again after it was sent, and a rule first changed after', () => {
    expect(
      editsLeftAfterSave(
        { walk_in_cutoff_mins: 20, opening_time: '07:00' },
        { walk_in_cutoff_mins: 15 },
        saved,
      ),
    ).toEqual({ walk_in_cutoff_mins: 20, opening_time: '07:00' });
  });

  it('keeps a rule put back to its old value after it was sent (it now differs from the saved one)', () => {
    expect(
      editsLeftAfterSave({ walk_in_cutoff_mins: 10 }, { walk_in_cutoff_mins: 15 }, saved),
    ).toEqual({ walk_in_cutoff_mins: 10 });
  });

  it('drops an edit that matches the saved rules (an edit put back before sending, or the server agreeing)', () => {
    expect(
      editsLeftAfterSave(
        { opening_time: '08:00', max_courts_per_day: null, walk_in_cutoff_mins: 15 },
        {},
        saved,
      ),
    ).toEqual({});
  });

  it('always keeps a renewal box that is not a valid number', () => {
    const broken = { ...saved, verification_validity_months: null } as unknown as Settings;
    expect(editsLeftAfterSave({ verification_validity_months: Number.NaN }, {}, broken)).toEqual({
      verification_validity_months: Number.NaN,
    });
  });
});
