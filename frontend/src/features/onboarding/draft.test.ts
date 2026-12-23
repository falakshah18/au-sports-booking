import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as draft from './draft';
import {
  clearOnboardingDraft,
  DRAFT_MAX_AGE_MS,
  draftTabId,
  loadPhotoDraft,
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
 * IndexedDB on this device, until the photos are sent, for the same student (since the review of
 * #354: only for the same tab, for at most an hour; see below).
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

  it('a draft older than the limit (or dated in the future) is thrown away', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    await store.put({
      userId: 'u-1',
      tabId: draftTabId()!,
      savedAt: Date.now() - DRAFT_MAX_AGE_MS - 1,
      photos: { front: jpeg('a.jpg') },
    });
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
    await store.put({
      userId: 'u-1',
      tabId: draftTabId()!,
      savedAt: Date.now() + 60_000,
      photos: { front: jpeg('a.jpg') },
    });
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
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
      tabId: draftTabId()!,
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

/*
 * Review of #354 (23 Dec 2026): the ID photos were kept at rest for 24 hours, and a new tab or a
 * reopened browser still found them. Now the device copy is kept only for the tab that picked
 * the photos (a random marker in that tab's sessionStorage, which survives a reload but not a new
 * tab) and for at most DRAFT_MAX_AGE_MS (1 hour; the owner decides the final value).
 */
describe('the device copy: this tab only, for at most an hour', () => {
  /** Another tab, or the browser closed and opened again: its sessionStorage starts empty. */
  function newTab() {
    reload();
    sessionStorage.clear();
  }

  async function savedInThisTab(store: ReturnType<typeof fakeStore>, userId = 'u-1') {
    savePhotoDraft(userId, { front: jpeg('front.jpg') });
    await vi.waitFor(() => expect(store.record()).toBeDefined());
    return store.record()!;
  }

  it('keeps it for one hour at most (a named constant the owner can change)', () => {
    expect(DRAFT_MAX_AGE_MS).toBe(60 * 60 * 1000);
    expect(draft).not.toHaveProperty('MAX_AGE_MS');
  });

  it("marks the copy with this tab's random marker; sessionStorage holds only that marker", async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    const kept = await savedInThisTab(store);
    expect(kept.tabId).toBe(draftTabId());
    expect(kept.tabId).toMatch(/^[\w-]{16,}$/);
    expect(sessionStorage.length).toBe(1);
    expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe(kept.tabId);
    expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/front|jpe?g|u-1/);
  });

  it('the marker stays the same for the whole tab (every save, every reload)', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    const first = draftTabId();
    await savedInThisTab(store);
    reload();
    setDraftStoreForTests(store);
    expect(draftTabId()).toBe(first);
  });

  it('a reload in the same tab brings the photos back', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    await savedInThisTab(store);
    reload();
    setDraftStoreForTests(store);
    expect((await restorePhotoDraft('u-1')).front?.name).toBe('front.jpg');
  });

  it('a new tab, or the browser opened again, never gets them, and they are deleted', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    await savedInThisTab(store);
    newTab();
    setDraftStoreForTests(store);
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
  });

  it('a copy made in another tab (another marker) is deleted, not restored', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    await store.put({
      userId: 'u-1',
      tabId: 'another-tab-0000000000',
      savedAt: Date.now(),
      photos: { front: jpeg('front.jpg') },
    });
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
  });

  it('59 minutes old comes back; 61 minutes old is deleted', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    const at = (minutesAgo: number): StoredDraft => ({
      userId: 'u-1',
      tabId: draftTabId()!,
      savedAt: Date.now() - minutesAgo * 60_000,
      photos: { front: jpeg('front.jpg') },
    });
    await store.put(at(59));
    expect((await restorePhotoDraft('u-1')).front?.name).toBe('front.jpg');
    reload();
    setDraftStoreForTests(store);
    await store.put(at(61));
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
  });

  it("another student's copy is deleted even in the same tab", async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    await savedInThisTab(store, 'u-1');
    reload();
    setDraftStoreForTests(store);
    expect(await restorePhotoDraft('u-2')).toEqual({});
    expect(store.record()).toBeUndefined();
  });

  it('is deleted from the device an hour after it was saved, even with the tab still open', async () => {
    vi.useFakeTimers();
    try {
      const store = fakeStore();
      setDraftStoreForTests(store);
      savePhotoDraft('u-1', { front: jpeg('front.jpg') });
      await vi.advanceTimersByTimeAsync(0);
      expect(store.record()).toBeDefined();
      await vi.advanceTimersByTimeAsync(DRAFT_MAX_AGE_MS - 1_000);
      expect(store.record()).toBeDefined();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(store.record()).toBeUndefined();
      // What is on the page now stays until the student leaves it.
      expect(loadPhotoDraft('u-1').front?.name).toBe('front.jpg');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a newer save restarts the hour; a restore keeps only what is left of it', async () => {
    vi.useFakeTimers();
    try {
      const store = fakeStore();
      setDraftStoreForTests(store);
      savePhotoDraft('u-1', { front: jpeg('front.jpg') });
      await vi.advanceTimersByTimeAsync(40 * 60_000);
      savePhotoDraft('u-1', { front: jpeg('front.jpg'), back: jpeg('back.jpg') });
      await vi.advanceTimersByTimeAsync(30 * 60_000); // 70 min after the first save
      expect(store.record()?.photos.back?.name).toBe('back.jpg');

      reload(); // 30 min after the last save: 30 min left
      setDraftStoreForTests(store);
      expect((await restorePhotoDraft('u-1')).back?.name).toBe('back.jpg');
      await vi.advanceTimersByTimeAsync(29 * 60_000);
      expect(store.record()).toBeDefined();
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(store.record()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a sign-out stops the timer, so it never deletes a later copy', async () => {
    vi.useFakeTimers();
    try {
      const store = fakeStore();
      setDraftStoreForTests(store);
      savePhotoDraft('u-1', { front: jpeg('front.jpg') });
      await vi.advanceTimersByTimeAsync(50 * 60_000);
      clearOnboardingDraft();
      await vi.advanceTimersByTimeAsync(0);
      savePhotoDraft('u-2', { front: jpeg('front-2.jpg') });
      await vi.advanceTimersByTimeAsync(20 * 60_000); // past the first copy's hour
      expect(store.record()?.userId).toBe('u-2');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the device copy: break it', () => {
  it.each([
    ['null', null],
    ['a string', 'photos'],
    ['an array', [1, 2]],
    ['savedAt not a number', { userId: 'u-1', savedAt: 'now', photos: {} }],
    ['savedAt NaN', { userId: 'u-1', savedAt: Number.NaN, photos: {} }],
    ['photos missing', { userId: 'u-1', savedAt: 0 }],
    ['userId a number', { userId: 1, savedAt: 0, photos: {} }],
  ])('a corrupt record (%s) is deleted and nothing is restored', async (_name, record) => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    const tabId = draftTabId()!;
    const corrupt =
      record && typeof record === 'object' && !Array.isArray(record)
        ? { tabId, ...record }
        : record;
    store.mocks.get.mockResolvedValueOnce(corrupt as unknown as StoredDraft);
    await store.put({ userId: 'u-1', tabId, savedAt: Date.now(), photos: {} });
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
  });

  it('a copy with no marker (left by the old 24-hour version) is deleted', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    draftTabId(); // this tab has its marker
    await store.put({
      userId: 'u-1',
      savedAt: Date.now() - 60_000,
      photos: { front: jpeg('front.jpg') },
    } as unknown as StoredDraft);
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
  });

  it('a copy dated in the future (a clock set ahead, then back) is deleted', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    await store.put({
      userId: 'u-1',
      tabId: draftTabId()!,
      savedAt: Date.now() + 5 * 60_000,
      photos: { front: jpeg('front.jpg') },
    });
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
  });

  it('a device clock moved ahead by more than an hour after saving: deleted', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    savePhotoDraft('u-1', { front: jpeg('front.jpg') });
    await vi.waitFor(() => expect(store.record()).toBeDefined());
    reload();
    setDraftStoreForTests(store);
    vi.setSystemTime(Date.now() + DRAFT_MAX_AGE_MS + 60_000);
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
  });

  it('with sessionStorage blocked, nothing is written to the device and an old copy is deleted', async () => {
    const store = fakeStore();
    setDraftStoreForTests(store);
    await store.put({
      userId: 'u-1',
      tabId: 'whatever-tab-0000000000',
      savedAt: Date.now(),
      photos: { front: jpeg('old.jpg') },
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(draftTabId()).toBeNull();
    expect(await restorePhotoDraft('u-1')).toEqual({});
    expect(store.record()).toBeUndefined();
    savePhotoDraft('u-1', { front: jpeg('front.jpg') });
    await Promise.resolve();
    expect(store.mocks.put).toHaveBeenCalledTimes(1); // only the old copy put above
    // The photos still work on the page itself.
    expect(loadPhotoDraft('u-1').front?.name).toBe('front.jpg');
  });

  it('a marker someone typed into sessionStorage that is not ours-shaped is replaced', () => {
    sessionStorage.setItem('onboarding-draft-tab', '');
    const id = draftTabId();
    expect(id).toMatch(/^[\w-]{16,}$/);
    expect(sessionStorage.getItem('onboarding-draft-tab')).toBe(id);
  });
});
