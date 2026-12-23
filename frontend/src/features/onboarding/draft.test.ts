import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as draft from './draft';
import {
  clearOnboardingDraft,
  loadPhotoDraft,
  MAX_AGE_MS,
  restorePhotoDraft,
  savePhotoDraft,
  setDraftStoreForTests,
  type DraftStore,
  type StoredDraft,
} from './draft';

const jpeg = (name: string) => new File([new Uint8Array(8)], name, { type: 'image/jpeg' });

beforeEach(() => {
  setDraftStoreForTests(null);
  sessionStorage.clear();
  clearOnboardingDraft();
});
afterEach(() => {
  vi.restoreAllMocks();
  setDraftStoreForTests(undefined);
});

/** IndexedDB stand-in: one record, like the real store. */
function fakeStore() {
  let record: StoredDraft | undefined;
  const get = vi.fn(() => Promise.resolve(record));
  const put = vi.fn((draft: StoredDraft) => {
    record = draft;
    return Promise.resolve();
  });
  const clear = vi.fn(() => {
    record = undefined;
    return Promise.resolve();
  });
  const store: DraftStore & {
    record: () => StoredDraft | undefined;
    mocks: { get: typeof get; put: typeof put };
  } = { get, put, clear, record: () => record, mocks: { get, put } };
  return store;
}

/** A reload or a tab the browser discarded: memory is gone, the device copy stays. */
function reload() {
  const keep = setDraftStoreForTests;
  keep(null);
  clearOnboardingDraft(); // empties memory only (no store set)
}

describe('photo draft', () => {
  it("never hands one student's ID photos to another (shared device, persona switch)", () => {
    savePhotoDraft('u-first', { front: jpeg('front.jpg') });
    expect(loadPhotoDraft('u-second')).toEqual({});
    expect(loadPhotoDraft('u-first').front?.name).toBe('front.jpg');
  });

  it('never puts the photos in localStorage or sessionStorage', () => {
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

/*
 * Raters, 22 Dec 2026 (Android low-end, iPhone): opening the camera app often makes the browser
 * discard the tab, and the reload lost the photo already picked. The draft is now also kept in
 * IndexedDB on this device, until the photos are sent, for at most a day, for the same student.
 */
describe('photo draft kept on the device across a reload', () => {
  it('a reload brings back the photos the same student picked', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    savePhotoDraft('u-1', { front: jpeg('front.jpg') });
    await vi.waitFor(() => expect(store.record()?.photos.front?.name).toBe('front.jpg'));
    reload();
    setDraftStoreForTests(store);
    expect(loadPhotoDraft('u-1')).toEqual({});
    const restored = await restorePhotoDraft('u-1');
    expect(restored.front?.name).toBe('front.jpg');
    expect(loadPhotoDraft('u-1').front?.name).toBe('front.jpg');
  });

  it('another student on the same device never gets them, and they are deleted', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    savePhotoDraft('u-1', { front: jpeg('front.jpg') });
    await vi.waitFor(() => expect(store.record()).toBeDefined());
    reload();
    setDraftStoreForTests(store);
    expect(await restorePhotoDraft('u-2')).toEqual({});
    expect(store.record()).toBeUndefined();
  });

  it('a draft older than a day (or dated in the future) is thrown away', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    await store.put({
      userId: 'u-1',
      savedAt: Date.now() - MAX_AGE_MS - 1,
      photos: { front: jpeg('a.jpg') },
    });
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
    await store.put({
      userId: 'u-1',
      savedAt: Date.now() + 60_000,
      photos: { front: jpeg('a.jpg') },
    });
    expect(await restorePhotoDraft('u-1')).toEqual({});
  });

  it('sending, signing out or the session ending deletes the device copy', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    savePhotoDraft('u-1', { front: jpeg('front.jpg'), back: jpeg('back.jpg') });
    await vi.waitFor(() => expect(store.record()).toBeDefined());
    clearOnboardingDraft();
    await vi.waitFor(() => expect(store.record()).toBeUndefined());
  });

  it('ignores junk in the store (empty or non-file entries) and a store that fails', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    await store.put({
      userId: 'u-1',
      savedAt: Date.now(),
      photos: { front: new File([], 'empty.jpg'), back: 'nope' as unknown as File },
    });
    expect(await restorePhotoDraft('u-1')).toEqual({});
    const { get, put } = store.mocks;
    get.mockRejectedValueOnce(new Error('QuotaExceeded'));
    expect(await restorePhotoDraft('u-1')).toEqual({});
    put.mockRejectedValueOnce(new Error('QuotaExceeded'));
    expect(() => savePhotoDraft('u-1', { front: jpeg('f.jpg') })).not.toThrow();
  });

  it('saving with no photos left deletes the device copy instead of writing an empty one', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    savePhotoDraft('u-1', { front: jpeg('front.jpg') });
    await vi.waitFor(() => expect(store.record()).toBeDefined());
    savePhotoDraft('u-1', {});
    await vi.waitFor(() => expect(store.record()).toBeUndefined());
  });
});
