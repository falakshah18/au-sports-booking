import { describe, expect, it } from 'vitest';
import type { Settings } from '@/lib/api/types';
import { changedSettings } from './settingsPatch';

const server = {
  opening_time: '08:00',
  no_show_after_mins: 10,
  max_courts_per_day: null,
  id_approver_roles: ['super_admin'],
  verification_validity_months: 6,
} as Settings;

describe('changedSettings', () => {
  it('sends only the keys that differ from the saved rules', () => {
    expect(
      changedSettings(server, {
        opening_time: '08:00',
        no_show_after_mins: 15,
        id_approver_roles: ['super_admin'],
        verification_validity_months: 12,
      }),
    ).toEqual({ no_show_after_mins: 15, verification_validity_months: 12 });
  });

  it('sends nothing when an edit was put back, and keeps null as a real value', () => {
    expect(changedSettings(server, { no_show_after_mins: 10, max_courts_per_day: null })).toEqual(
      {},
    );
    expect(changedSettings(server, { max_courts_per_day: 3 })).toEqual({ max_courts_per_day: 3 });
  });
});
