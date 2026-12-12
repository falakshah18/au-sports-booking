import { beforeEach, describe, expect, it } from 'vitest';
import { clearOnboardingDraft, loadPhotoDraft, savePhotoDraft } from './draft';

const jpeg = (name: string) => new File([new Uint8Array(8)], name, { type: 'image/jpeg' });

beforeEach(() => {
  sessionStorage.clear();
  clearOnboardingDraft();
});

describe('photo draft', () => {
  it("never hands one student's ID photos to another (shared device, persona switch)", () => {
    savePhotoDraft('u-first', { front: jpeg('front.jpg') });
    expect(loadPhotoDraft('u-second')).toEqual({});
    expect(loadPhotoDraft('u-first').front?.name).toBe('front.jpg');
  });
});
