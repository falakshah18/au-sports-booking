/**
 * The ID photos the student has picked so far, for one user id, until they are sent.
 *
 * In memory, and since 23 Dec 2026 also in IndexedDB on this device (raters: on a low-memory phone
 * the browser often discards the tab while the camera app is open, and a reload lost the front
 * photo while the back was being taken). The copy on the device is kept only until the photos are
 * sent, for at most `MAX_AGE_MS`, and only for the same user: it is deleted after a successful
 * submit, on sign-out and when the session ends, and a different student on a shared device never
 * sees it. It never leaves the device except in the student's own upload.
 */
import type { IdCardSide } from '@/lib/api/types';

/** The files that will be uploaded, per side. Thumbnails are made (and revoked) by the tile. */
export type PhotoSet = Partial<Record<IdCardSide, File>>;

/** A kept draft older than this is thrown away instead of restored. */
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Key of the removed programme step's draft: cleared too, so no stale copy lingers. */
const LEGACY_DETAILS_KEY = 'onboarding-draft';

/** What is written to the device. */
export interface StoredDraft {
  userId: string;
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
  const write = hasPhotos(photos)
    ? device.put({ userId, savedAt: Date.now(), photos: { ...photos } })
    : device.clear();
  // A full or blocked storage only means the photos are not kept across a reload.
  write.catch(() => {});
}

/**
 * The draft after a reload: the one in memory, else the one kept on this device for this user
 * (not older than `MAX_AGE_MS`). Another user's or an old draft is deleted, never returned.
 */
export async function restorePhotoDraft(userId: string): Promise<PhotoSet> {
  const inMemory = loadPhotoDraft(userId);
  if (hasPhotos(inMemory)) return inMemory;
  const device = deviceStore();
  if (!device) return {};
  try {
    const kept = await device.get();
    if (!kept) return {};
    const fresh = Date.now() - kept.savedAt <= MAX_AGE_MS && kept.savedAt <= Date.now();
    if (kept.userId !== userId || !fresh) {
      await device.clear();
      return {};
    }
    const photos: PhotoSet = {};
    for (const side of ['front', 'back'] as const) {
      const file = kept.photos?.[side];
      if (file instanceof Blob && file.size > 0) photos[side] = file;
    }
    // Something picked meanwhile in this tab wins.
    if (hasPhotos(loadPhotoDraft(userId))) return loadPhotoDraft(userId);
    photoDraft = { userId, photos };
    return { ...photos };
  } catch {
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
  deviceStore()
    ?.clear()
    .catch(() => {});
}
