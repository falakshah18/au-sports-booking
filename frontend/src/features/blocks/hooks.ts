import { useEffect, useMemo, useRef, useState } from 'react';
import { Permission } from '@/auth/permissions';
import { useCan, useSession } from '@/auth/useSession';
import { useSettings, useStaffHomeSummary, useSports } from '@/lib/api/queries';
import type { Sport } from '@/lib/api/types';
import { toIstDateString } from '@/lib/time';
import type { BlockRules } from './blockModel';

const DEBOUNCE_MS = import.meta.env.MODE === 'test' ? 0 : 500;

/** `value` after it has stopped changing for a moment (compared by content). */
export function useDebouncedValue<T>(value: T, delay = DEBOUNCE_MS): T {
  const serialized = JSON.stringify(value);
  const [debounced, setDebounced] = useState<string>(serialized);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(serialized), delay);
    return () => clearTimeout(timer);
  }, [serialized, delay]);
  return JSON.parse(debounced) as T;
}

/**
 * A clash check that failed is asked again by the next edit, once the typing pauses (F-02, QA
 * 25 Dec 2026): the reason is not part of the check, so typing it left "Please try again" and a
 * dead save button on screen until a court or a time changed. Returns the function to call on
 * every edit. `failed` is the check's error when asking again can mend it (else null); `stale`
 * says new times are waiting to be checked (they are checked on their own, so nothing is resent).
 */
export function useCheckAgainOnEdit(
  failed: unknown,
  stale: boolean,
  tryAgain: () => Promise<unknown>,
): () => void {
  const [edits, setEdits] = useState(0);
  const settled = useDebouncedValue(edits);
  const latest = useRef({ failed, stale, tryAgain });
  useEffect(() => {
    latest.current = { failed, stale, tryAgain };
  });
  useEffect(() => {
    if (settled === 0) return;
    const now = latest.current;
    // One request per key at a time: tryAgain sends nothing while one is on its way.
    if (now.failed && !now.stale) void now.tryAgain();
  }, [settled]);
  return () => {
    if (latest.current.failed) setEdits((n) => n + 1);
  };
}

/** `max_block_series_days` default (business-rules.md), while the real value isn't known. */
const DEFAULT_SERIES_DAYS = 183;

/**
 * A usable series limit: a whole number of days, at least 1 (the database CHECK). Anything else
 * (missing, 0, negative, a fraction) counts as unknown, so the form never refuses every series.
 */
function seriesDays(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
}

/** The server's "today" (from the polled Home summary), else the device's IST date. */
function serverToday(serverTime: string | undefined): string {
  return toIstDateString(serverTime ?? Date.now());
}

/** The server's clock as the Home summary last told it. */
export interface ServerClock {
  serverTime: string | undefined;
  /** `Date.now()` when that answer arrived (0 while there is none). */
  serverTimeReceivedAt: number;
  /** Home has answered or failed, so a new block can choose its hour. */
  serverTimeSettled: boolean;
}

/** The server's time now: its last answer plus the time since (`undefined` while unknown). */
export function serverNowIso(
  serverTime: string | undefined,
  receivedAt: number,
  now = Date.now(),
): string | undefined {
  if (serverTime === undefined) return undefined;
  return new Date(Date.parse(serverTime) + Math.max(0, now - receivedAt)).toISOString();
}

/**
 * Rules the block form needs, from Booking rules (Super admins) or `me.settings` (Admins,
 * who can't call `GET /admin/settings`), with the docs' defaults as a fallback.
 */
export function useBlockRules(): BlockRules & ServerClock {
  const { me } = useSession();
  const canManageSetup = useCan(Permission.MANAGE_SETUP);
  const { data: settings } = useSettings({ enabled: canManageSetup });
  const home = useStaffHomeSummary();
  const summary = home.data;
  return {
    today: serverToday(summary?.server_time),
    serverTime: summary?.server_time,
    serverTimeReceivedAt: home.dataUpdatedAt,
    serverTimeSettled: summary !== undefined || home.isError,
    maxSeriesDays:
      seriesDays(settings?.max_block_series_days) ??
      seriesDays(me?.settings.max_block_series_days) ??
      DEFAULT_SERIES_DAYS,
    granularity: settings?.block_granularity_mins ?? me?.settings.block_granularity_mins ?? 15,
    opening: settings?.opening_time ?? me?.settings.opening_time ?? '08:00',
    closing: settings?.closing_time ?? me?.settings.closing_time ?? '21:00',
  };
}

/** Active sports with their active courts, plus a venue-id → "Badminton · Court 1" lookup. */
export function useCourts() {
  const sports = useSports();
  // GET /sports lists active sports and courts only, so mark them active for the staff form.
  // Admins can't call GET /admin/sports, so the public list is used on purpose.
  const list = useMemo<Sport[]>(
    () =>
      (sports.data ?? []).map((sport) => ({
        ...sport,
        is_active: true,
        venues: sport.venues.map((venue) => ({ ...venue, sport_id: sport.id, is_active: true })),
      })),
    [sports.data],
  );
  const names = new Map<number, string>();
  for (const sport of list) {
    for (const venue of sport.venues) names.set(venue.id, `${sport.name} · ${venue.name}`);
  }
  return {
    sports: list,
    /** `GET /sports` itself, for its load-error notice and Try again (useLoadFailure). */
    query: sports,
    isPending: sports.isPending,
    error: sports.error,
    venueName: (id: number) => names.get(id) ?? 'Court',
    venueShortName: (id: number) =>
      list.flatMap((s) => s.venues).find((v) => v.id === id)?.name ?? 'Court',
  };
}
