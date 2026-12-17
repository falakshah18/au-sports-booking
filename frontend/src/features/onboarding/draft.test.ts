import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as draft from './draft';
import { clearOnboardingDraft, loadPhotoDraft, savePhotoDraft } from './draft';

const jpeg = (name: string) => new File([new Uint8Array(8)], name, { type: 'image/jpeg' });

beforeEach(() => {
  sessionStorage.clear();
  clearOnboardingDraft();
});
afterEach(() => vi.restoreAllMocks());

describe('photo draft', () => {
  it("never hands one student's ID photos to another (shared device, persona switch)", () => {
    savePhotoDraft('u-first', { front: jpeg('front.jpg') });
    expect(loadPhotoDraft('u-second')).toEqual({});
    expect(loadPhotoDraft('u-first').front?.name).toBe('front.jpg');
  });

  it('keeps the photos in memory only, never in storage', () => {
    const localBefore = JSON.stringify({ ...localStorage });
    savePhotoDraft('u-1', { front: jpeg('front.jpg'), back: jpeg('back.jpg') });
    expect(sessionStorage.length).toBe(0);
    expect(JSON.stringify({ ...localStorage })).toBe(localBefore);
    expect(Object.keys(loadPhotoDraft('u-1')).sort()).toEqual(['back', 'front']);
  });

  it('hands out a copy, so changing it does not change the draft', () => {
    savePhotoDraft('u-1', { front: jpeg('front.jpg') });
    const copy = loadPhotoDraft('u-1');
    copy.back = jpeg('back.jpg');
    expect(loadPhotoDraft('u-1').back).toBeUndefined();
  });

  it('is gone after clearOnboardingDraft', () => {
    savePhotoDraft('u-1', { front: jpeg('front.jpg') });
    clearOnboardingDraft();
    expect(loadPhotoDraft('u-1')).toEqual({});
  });
});

describe('the removed programme step', () => {
  it('has no details draft or admission years any more', () => {
    expect(draft).not.toHaveProperty('saveDetailsDraft');
    expect(draft).not.toHaveProperty('loadDetailsDraft');
    expect(draft).not.toHaveProperty('admissionYears');
  });

  it('clearOnboardingDraft also removes an old onboarding-draft left in storage', () => {
    sessionStorage.setItem('onboarding-draft', JSON.stringify({ program_id: 3 }));
    clearOnboardingDraft();
    expect(sessionStorage.getItem('onboarding-draft')).toBeNull();
  });

  it('copes with storage that throws (private mode)', () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    savePhotoDraft('u-1', { front: jpeg('front.jpg') });
    expect(() => clearOnboardingDraft()).not.toThrow();
    expect(loadPhotoDraft('u-1')).toEqual({});
  });
});
