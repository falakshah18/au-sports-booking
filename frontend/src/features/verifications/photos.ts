import { useEffect, useState } from 'react';
import { idCardImageUrl } from '@/lib/api/endpoints';
import type { AdminStudent, IdCardSide } from '@/lib/api/types';

/** What the approver sees when a photo can't be fetched. */
export const PHOTO_ERROR_TEXT = "Photo couldn't load. Try again.";

/**
 * The staff-only photo URL. `version` is the student's `id_card_uploaded_at`: the path stays the
 * same when they send new photos, so without it the old picture stayed on screen. Photos are
 * `Cache-Control: no-store`; a retry adds a throwaway query so the browser really asks again after
 * a failed load. The server ignores both.
 */
export function photoSrc(
  userId: string,
  side: IdCardSide,
  attempt: number,
  version?: string | null,
): string {
  const query = new URLSearchParams();
  if (version) query.set('v', version);
  if (attempt > 0) query.set('retry', String(attempt));
  const url = idCardImageUrl(userId, side);
  return query.size === 0 ? url : `${url}${url.includes('?') ? '&' : '?'}${query}`;
}

/** Fetch the next student's photos ahead of time (only the next one, never the whole queue). */
export function usePreloadPhotos(userId: string | null | undefined, version?: string | null) {
  useEffect(() => {
    if (!userId) return;
    // Not cancelled on cleanup: when this student becomes the current one, the request in flight
    // is the one their photos are waiting for.
    for (const side of ['front', 'back'] as const) {
      new Image().src = photoSrc(userId, side, 0, version);
    }
  }, [userId, version]);
}

type PhotoTimes = Pick<AdminStudent, 'id' | 'id_card_uploaded_at'>;

interface Seen {
  at: string | null;
  /** The server refused `at` as out of date: the next time the student is listed with counts. */
  refused: boolean;
}

/**
 * The `id_card_uploaded_at` a decision is about: the photos each student was first shown with,
 * not whatever the list holds at the click. A refetch can put new photos on screen between
 * looking and clicking; sending their time would approve or reject photos nobody checked, while
 * the older time gets `409 ID_PHOTOS_CHANGED` (bulk: `PHOTOS_CHANGED`). Once the reviewer has
 * been told that (`refuse`), or opens the photos again (`look`), the new ones count.
 */
export function useSeenPhotos(students: readonly PhotoTimes[]) {
  const [seen, setSeen] = useState<ReadonlyMap<string, Seen>>(() => new Map());
  const unrecorded = students.filter((s) => {
    const was = seen.get(s.id);
    return !was || (was.refused && was.at !== s.id_card_uploaded_at);
  });
  // During render, so no click can ever come between a photo showing and its time being kept.
  if (unrecorded.length > 0) {
    setSeen(
      new Map([
        ...seen,
        ...unrecorded.map((s) => [s.id, { at: s.id_card_uploaded_at, refused: false }] as const),
      ]),
    );
  }
  return {
    at: (id: string) => seen.get(id)?.at ?? null,
    refuse: (ids: string[]) =>
      setSeen(
        (current) =>
          new Map(
            [...current].map(([id, was]) => [
              id,
              ids.includes(id) ? { ...was, refused: true } : was,
            ]),
          ),
      ),
    look: (student: PhotoTimes) =>
      setSeen((current) =>
        new Map(current).set(student.id, { at: student.id_card_uploaded_at, refused: false }),
      ),
  };
}
