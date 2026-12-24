/**
 * The ID photos the student has picked so far, for one user id, until they are sent.
 *
 * In memory, and since 23 Dec 2026 also in IndexedDB on this device (raters: on a low-memory phone
 * the browser often discards the tab while the camera app is open, and a reload lost the front
 * photo while the back was being taken). The copy on the device is only a way through a reload:
 *
 * - only in the tab that picked the photos: the copy carries a random marker kept in that tab's
 *   sessionStorage, which a reload keeps and a new tab (or the browser opened again) does not
 *   have, so there the copy is deleted instead of restored;
 * - for at most `DRAFT_MAX_AGE_MS` (1 hour) after the last photo was picked: deleted then, while
 *   the tab is open, and never restored when older;
 * - only for the same user: another student on a shared device never sees it;
 * - deleted after a successful submit, on sign-out and when the session ends.
 *
 * It never leaves the device except in the student's own upload. A copy left by a tab that was
 * closed stays in the browser's storage until the app next opens the photo page, the student
 * signs out or the session ends there; it is never shown again (review of #354, 23 Dec 2026).
 */
import type { IdCardSide } from '@/lib/api/types';

/** The files that will be uploaded, per side. Thumbnails are made (and revoked) by the tile. */
export type PhotoSet = Partial<Record<IdCardSide, File>>;

/**
 * How long the device copy is kept after the last photo was picked: 1 hour (it was 24 hours until
 * the review of #354). The owner is deciding the final value (open item, privacy-and-data.md);
 * change it here only.
 */
export const DRAFT_MAX_AGE_MS = 60 * 60 * 1000;

/** Key of the removed programme step's draft: cleared too, so no stale copy lingers. */
const LEGACY_DETAILS_KEY = 'onboarding-draft';

/** sessionStorage key of this tab's marker (a random id, nothing about the student). */
const TAB_KEY = 'onboarding-draft-tab';

/** What is written to the device. */
export interface StoredDraft {
  userId: string;
  /** The marker of the tab that picked the photos (`draftTabId()`). */
  tabId: string;
  savedAt: number;
  photos: PhotoSet;
}

/** Where the draft is kept on the device (IndexedDB; a stand-in in tests). */
export interface DraftStore {
  get(): Promise<StoredDraft | undefined>;
  put(draft: StoredDraft): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = 'au-sports-booking';
const STORE_NAME = 'onboarding-draft';
const KEY = 'photos';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/** IndexedDB, or nothing at all when the browser has none (private mode in some browsers). */
function indexedDbStore(): DraftStore | null {
  if (typeof indexedDB === 'undefined') return null;
  let opening: Promise<IDBDatabase> | null = null;
  const open = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE_NAME);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    });
    return opening;
  };
  const run = async <T>(
    mode: IDBTransactionMode,
    act: (store: IDBObjectStore) => IDBRequest<T>,
  ) => {
    const db = await open();
    return request(act(db.transaction(STORE_NAME, mode).objectStore(STORE_NAME)));
  };
  return {
    get: () => run('readonly', (store) => store.get(KEY) as IDBRequest<StoredDraft | undefined>),
    put: async (draft) => {
      await run('readwrite', (store) => store.put(draft, KEY));
    },
    clear: async () => {
      await run('readwrite', (store) => store.delete(KEY));
    },
  };
}

let store: DraftStore | null | undefined;
function deviceStore(): DraftStore | null {
  if (store === undefined) store = indexedDbStore();
  return store;
}

/** Tests: put a stand-in store in place (or `null` for none); `undefined` goes back to IndexedDB. */
export function setDraftStoreForTests(next: DraftStore | null | undefined): void {
  store = next;
}

const newTabId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;

/**
 * This tab's marker, made the first time it is needed. sessionStorage belongs to one tab: a
 * reload keeps it, a new tab or a browser opened again starts without it. `null` when storage is
 * blocked: then nothing is kept on the device, because no copy could be tied to this tab.
 */
export function draftTabId(): string | null {
  try {
    const kept = sessionStorage.getItem(TAB_KEY);
    if (kept && /^[\w-]{16,}$/.test(kept)) return kept;
    const id = newTabId();
    sessionStorage.setItem(TAB_KEY, id);
    return sessionStorage.getItem(TAB_KEY) === id ? id : null;
  } catch {
    return null;
  }
}

/** Deletes the device copy an hour after it was saved, even if this tab stays open. */
let expiryTimer: ReturnType<typeof setTimeout> | undefined;

function stopExpiry(): void {
  if (expiryTimer !== undefined) clearTimeout(expiryTimer);
  expiryTimer = undefined;
}

function scheduleExpiry(device: DraftStore, savedAt: number): void {
  stopExpiry();
  const left = Math.max(0, savedAt + DRAFT_MAX_AGE_MS - Date.now());
  expiryTimer = setTimeout(() => {
    expiryTimer = undefined;
    device
      .get()
      // Only that copy (or an older one): a newer save, even from another tab, stays.
      .then((kept) =>
        isRecord(kept) && !(Number(kept.savedAt) > savedAt) ? device.clear() : undefined,
      )
      .catch(() => {});
  }, left + 1);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Kept per user id, so on a shared device one student's ID photos never show for the next. */
let photoDraft: { userId: string; photos: PhotoSet } | null = null;

export function loadPhotoDraft(userId: string): PhotoSet {
  return photoDraft?.userId === userId ? { ...photoDraft.photos } : {};
}

const hasPhotos = (photos: PhotoSet) => Boolean(photos.front ?? photos.back);

export function savePhotoDraft(userId: string, photos: PhotoSet): void {
  photoDraft = { userId, photos: { ...photos } };
  const device = deviceStore();
  if (!device) return;
  const tabId = hasPhotos(photos) ? draftTabId() : null;
  const savedAt = Date.now();
  if (tabId) scheduleExpiry(device, savedAt);
  else stopExpiry();
  const write = tabId
    ? device.put({ userId, tabId, savedAt, photos: { ...photos } })
    : device.clear();
  // A full or blocked storage only means the photos are not kept across a reload.
  write.catch(() => {});
}

/**
 * The kept copy, if it may be restored here: a well-formed record for this user, made in this tab
 * (same marker), not dated in the future and not older than `DRAFT_MAX_AGE_MS`.
 */
function restorable(kept: unknown, userId: string): (StoredDraft & { photos: object }) | null {
  if (!isRecord(kept)) return null;
  const { userId: owner, tabId, savedAt, photos } = kept;
  const thisTab = draftTabId();
  if (typeof owner !== 'string' || owner !== userId) return null;
  if (typeof tabId !== 'string' || !thisTab || tabId !== thisTab) return null;
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return null;
  const now = Date.now();
  if (savedAt > now || now - savedAt > DRAFT_MAX_AGE_MS) return null;
  if (!isRecord(photos)) return null;
  return kept as unknown as StoredDraft & { photos: object };
}

/**
 * The draft after a reload in the same tab: the one in memory, else the one kept on this device
 * (see `restorable`). Any other copy (another user's, another tab's, too old, unreadable) is
 * deleted, never returned.
 */
export async function restorePhotoDraft(userId: string): Promise<PhotoSet> {
  const inMemory = loadPhotoDraft(userId);
  if (hasPhotos(inMemory)) return inMemory;
  const device = deviceStore();
  if (!device) return {};
  try {
    const kept: unknown = await device.get();
    if (kept === undefined) return {};
    const draft = restorable(kept, userId);
    if (!draft) {
      await device.clear();
      return {};
    }
    const photos: PhotoSet = {};
    for (const side of ['front', 'back'] as const) {
      const file: unknown = (draft.photos as Record<string, unknown>)[side];
      if (file instanceof Blob && file.size > 0) photos[side] = file as File;
    }
    // Something picked meanwhile in this tab wins.
    if (hasPhotos(loadPhotoDraft(userId))) return loadPhotoDraft(userId);
    if (!hasPhotos(photos)) {
      await device.clear();
      return {};
    }
    photoDraft = { userId, photos };
    scheduleExpiry(device, draft.savedAt);
    return { ...photos };
  } catch {
    device.clear().catch(() => {});
    return {};
  }
}

/** After a successful submit, a sign-out or the end of the session: forget everything. */
export function clearOnboardingDraft(): void {
  try {
    sessionStorage.removeItem(LEGACY_DETAILS_KEY);
  } catch {
    // Storage unavailable: nothing was saved there either.
  }
  photoDraft = null;
  stopExpiry();
  deviceStore()
    ?.clear()
    .catch(() => {});
}
