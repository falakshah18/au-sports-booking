import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeMe } from '@/test/utils';
import {
  admissionYears,
  clearOnboardingDraft,
  completeDetails,
  currentDetails,
  loadDetailsDraft,
  loadPhotoDraft,
  saveDetailsDraft,
  savePhotoDraft,
} from './draft';

afterEach(() => {
  clearOnboardingDraft();
  sessionStorage.clear();
});

describe('details draft (sessionStorage, keyed by user)', () => {
  it('round-trips for the same user and is invisible to another user on a shared device', () => {
    saveDetailsDraft('u-1', { program_id: 3, admission_year: 2025 });
    expect(loadDetailsDraft('u-1')).toEqual({ program_id: 3, admission_year: 2025 });
    expect(loadDetailsDraft('u-2')).toBeNull();
  });

  it('ignores corrupt or tampered storage', () => {
    sessionStorage.setItem('au-onboarding-details', '{not json');
    expect(loadDetailsDraft('u-1')).toBeNull();
    sessionStorage.setItem(
      'au-onboarding-details',
      JSON.stringify({ user_id: 'u-1', program_id: '3', admission_year: 2025 }),
    );
    expect(loadDetailsDraft('u-1')).toBeNull();
    sessionStorage.setItem(
      'au-onboarding-details',
      JSON.stringify({ user_id: 'u-1', program_id: 1.5, admission_year: 2025 }),
    );
    expect(loadDetailsDraft('u-1')).toBeNull();
  });

  it('survives storage that throws (private mode / quota full)', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    expect(() => saveDetailsDraft('u-1', { program_id: 1, admission_year: 2024 })).not.toThrow();
  });

  it('falls back to what the server knows, and says when step 1 is still needed', () => {
    const me = makeMe({ id: 'u-1', program: null, admission_year: null });
    expect(currentDetails(me)).toEqual({ program_id: undefined, admission_year: undefined });
    expect(completeDetails(me)).toBeNull();
    const known = makeMe({ id: 'u-1' });
    expect(completeDetails(known)).toEqual({ program_id: 1, admission_year: 2024 });
    saveDetailsDraft('u-1', { program_id: 5, admission_year: 2023 });
    expect(completeDetails(known)).toEqual({ program_id: 5, admission_year: 2023 });
  });
});

describe('photo draft (memory only)', () => {
  it('is keyed by user and cleared (with preview URLs revoked) after submit', () => {
    if (typeof URL.revokeObjectURL !== 'function') URL.revokeObjectURL = () => {};
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const photo = { blob: new Blob(['x']), previewUrl: 'blob:front' };
    savePhotoDraft('u-1', { front: photo });
    expect(loadPhotoDraft('u-1').front).toBe(photo);
    expect(loadPhotoDraft('u-2')).toEqual({});
    clearOnboardingDraft();
    expect(loadPhotoDraft('u-1')).toEqual({});
    expect(revoke).toHaveBeenCalledWith('blob:front');
  });

  it('never writes photos to storage', () => {
    savePhotoDraft('u-1', { back: { blob: new Blob(['y']), previewUrl: null } });
    expect(sessionStorage.length).toBe(0);
    expect(Object.keys(localStorage).filter((k) => !k.startsWith('au-mock-'))).toEqual([]);
  });
});

describe('admissionYears', () => {
  it('offers nine years, newest first, and keeps an older saved year', () => {
    expect(admissionYears(2026)).toEqual([2026, 2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018]);
    expect(admissionYears(2026, 2010).at(-1)).toBe(2010);
    expect(admissionYears(2026, 2024)).toHaveLength(9);
    // A future year is never offered, even if saved.
    expect(admissionYears(2026, 2030)).not.toContain(2030);
  });
});
