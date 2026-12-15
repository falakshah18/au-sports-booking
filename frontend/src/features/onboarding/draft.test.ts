import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeMe } from '@/test/utils';
import {
  admissionYears,
  clearOnboardingDraft,
  completeDetails,
  currentDetails,
  GRADUATION_YEAR_MAX_AHEAD_YEARS,
  graduationYears,
  loadDetailsDraft,
  loadPhotoDraft,
  saveDetailsDraft,
  savePhotoDraft,
} from './draft';

const jpeg = (name: string) => new File([new Uint8Array(8)], name, { type: 'image/jpeg' });

beforeEach(() => {
  sessionStorage.clear();
  clearOnboardingDraft();
});
afterEach(() => vi.restoreAllMocks());

describe('details draft', () => {
  it('keeps only the programme id and both years under onboarding-draft', () => {
    saveDetailsDraft({
      program_id: 3,
      admission_year: 2023,
      graduation_year: 2027,
      email: 'x@ahduni.edu.in',
    } as never);
    expect(JSON.parse(sessionStorage.getItem('onboarding-draft')!)).toEqual({
      program_id: 3,
      admission_year: 2023,
      graduation_year: 2027,
    });
    expect(loadDetailsDraft()).toEqual({
      program_id: 3,
      admission_year: 2023,
      graduation_year: 2027,
    });
  });

  it('ignores a draft saved before the graduation year was asked', () => {
    sessionStorage.setItem(
      'onboarding-draft',
      JSON.stringify({ program_id: 3, admission_year: 2023 }),
    );
    expect(loadDetailsDraft()).toBeNull();
    for (const graduation of ['2027', 2027.5, null, true]) {
      sessionStorage.setItem(
        'onboarding-draft',
        JSON.stringify({ program_id: 3, admission_year: 2023, graduation_year: graduation }),
      );
      expect(loadDetailsDraft()).toBeNull();
    }
  });

  it('falls back to what the server knows, and needs step 1 when a year is missing', () => {
    const me = makeMe({
      program: { id: 4, name: 'BBA' },
      admission_year: 2022,
      graduation_year: 2026,
    });
    expect(currentDetails(me)).toEqual({
      program_id: 4,
      admission_year: 2022,
      graduation_year: 2026,
    });
    expect(completeDetails(me)).toEqual({
      program_id: 4,
      admission_year: 2022,
      graduation_year: 2026,
    });
    // Onboarded before 13 Dec 2026: no graduation year on file, so step 1 asks for it.
    const legacy = makeMe({
      program: { id: 4, name: 'BBA' },
      admission_year: 2022,
      graduation_year: null,
    });
    expect(currentDetails(legacy)).toEqual({
      program_id: 4,
      admission_year: 2022,
      graduation_year: undefined,
    });
    expect(completeDetails(legacy)).toBeNull();
  });

  it('is gone after clearOnboardingDraft', () => {
    saveDetailsDraft({ program_id: 3, admission_year: 2023, graduation_year: 2027 });
    savePhotoDraft('u-1', { front: jpeg('front.jpg') });
    clearOnboardingDraft();
    expect(sessionStorage.getItem('onboarding-draft')).toBeNull();
    expect(loadPhotoDraft('u-1')).toEqual({});
  });

  it('copes with storage that throws (private mode, quota)', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(() =>
      saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 }),
    ).not.toThrow();
    expect(() => clearOnboardingDraft()).not.toThrow();
  });
});

describe('admissionYears', () => {
  it('is this year back to fifty years ago, newest first', () => {
    const years = admissionYears(2026);
    expect(years).toHaveLength(51);
    expect(years[0]).toBe(2026);
    expect(years.at(-1)).toBe(1976);
  });
});

describe('graduationYears', () => {
  it('is the admission year up to ten years from now, soonest first (the API range)', () => {
    expect(GRADUATION_YEAR_MAX_AHEAD_YEARS).toBe(10);
    expect(graduationYears(2026, 2024)).toEqual([
      2024, 2025, 2026, 2027, 2028, 2029, 2030, 2031, 2032, 2033, 2034, 2035, 2036,
    ]);
    expect(graduationYears(2026, 2026)).toHaveLength(11);
  });

  it('starts at the oldest admission year while none is chosen', () => {
    const years = graduationYears(2026, undefined);
    expect(years[0]).toBe(1976);
    expect(years.at(-1)).toBe(2036);
    expect(years).toHaveLength(61);
  });
});

describe('photo draft', () => {
  it("never hands one student's ID photos to another (shared device, persona switch)", () => {
    savePhotoDraft('u-first', { front: jpeg('front.jpg') });
    expect(loadPhotoDraft('u-second')).toEqual({});
    expect(loadPhotoDraft('u-first').front?.name).toBe('front.jpg');
  });
});
