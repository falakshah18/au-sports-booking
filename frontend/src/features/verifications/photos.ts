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
  /** The server said these are not the latest photos. */
  refused: boolean;
}

/**
 * The upload time of each student's photos as first put on screen, which is what a decision sends:
 * if the student has sent new ones since, the server refuses (`409 ID_PHOTOS_CHANGED`). A refetch
 * never moves it. Only after a refusal (`refuse`) does it move on, once the list shows the newer
 * photos, so the next press is about those.
 */
export function useSeenPhotos(students: readonly PhotoTimes[]) {
  const [seen, setSeen] = useState<ReadonlyMap<string, Seen>>(() => new Map());
  const unrecorded = students.filter((s) => {
    const was = seen.get(s.id);
    return !was || (was.refused && was.at !== s.id_card_uploaded_at);
  });
  if (unrecorded.length > 0) {
    setSeen(
      new Map([
        ...seen,
        ...unrecorded.map((s) => [s.id, { at: s.id_card_uploaded_at, refused: false }] as const),
      ]),
    );
  }
  return {
    at: (id: string): string | null => seen.get(id)?.at ?? null,
    refuse: (id: string) =>
      setSeen((current) => {
        const was = current.get(id);
        return was ? new Map(current).set(id, { ...was, refused: true }) : current;
      }),
  };
}

export type PhotoStatus = 'loading' | 'loaded' | 'failed';

/**
 * Which ID photos have been drawn: by student, side and upload, so new photos start again as
 * `loading`. Nothing is decided about photos that are still loading.
 */
export function usePhotoStatuses() {
  const [statuses, setStatuses] = useState<ReadonlyMap<string, PhotoStatus>>(() => new Map());
  const key = (userId: string, side: IdCardSide, version: string | null | undefined) =>
    `${userId}:${side}:${version ?? ''}`;
  return {
    of: (userId: string, side: IdCardSide, version: string | null | undefined): PhotoStatus =>
      statuses.get(key(userId, side, version)) ?? 'loading',
    report: (
      userId: string,
      side: IdCardSide,
      version: string | null | undefined,
      status: PhotoStatus,
    ) => setStatuses((current) => new Map(current).set(key(userId, side, version), status)),
  };
}
