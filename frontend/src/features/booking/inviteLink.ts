import type { IsoDateTime, Slot, SlotGrid, SlotState } from '@/lib/api/types';
import { findSlot, invitePath, isBookable, LINK_MISS_TITLES, parseDeepLink } from './bookingUtils';

/*
 * Invite friends deep link helpers (#54) under the names the issue gives them. They are thin
 * wrappers over the helpers /book already uses (`parseDeepLink`, `invitePath`, `findSlot`,
 * `linkNotice` in bookingUtils, wired in #86), so a link is read, built and explained one way only.
 * The link carries only the sport, the court and the start (never who invited), and opening it
 * never books anything: the friend confirms their own spot (ADR-008).
 */

export interface InviteTarget {
  sportId: number;
  venueId: number;
  start: IsoDateTime;
}

export type InviteParams = (InviteTarget & { date: string }) | { error: 'invalid' };

/** `<origin>/book?sport=&venue=&start=`; `URLSearchParams` encodes `+05:30` as `%2B05%3A30`. */
export function buildInviteUrl(
  { sportId, venueId, start }: InviteTarget,
  origin: string = window.location.origin,
): string {
  return `${origin}${invitePath(sportId, venueId, start)}`;
}

/**
 * The link's sport, court, start and the start's IST date, or `{ error: 'invalid' }` (then /book
 * opens normally). Same rules as `parseDeepLink`: ids are plain positive integers (at most 9
 * digits), `start` an ISO 8601 time with an offset (`Z`, `+05:30`, `+0530`; a `+` a chat app
 * turned into a space is put back), on a day and time that exist.
 */
export function parseInviteParams(search: string): InviteParams {
  const link = parseDeepLink(new URLSearchParams(search));
  if (!link) return { error: 'invalid' };
  const { sportId, venueId, start, date } = link;
  return { sportId, venueId, start, date };
}

export type InviteMiss = 'not_found' | Exclude<SlotState, 'open' | 'last'>;

/**
 * Plain words for each reason a friend cannot book the linked slot: the titles /book shows
 * (`linkNotice`, `LINK_GONE`). The final wording is still an open question (decision item 40).
 */
export const INVITE_MISS_COPY: Readonly<Record<InviteMiss, string>> = LINK_MISS_TITLES;

/** Find the linked slot by instant (not string), or say why it can't be booked. */
export function matchInviteSlot(
  grid: SlotGrid,
  venueId: number,
  start: IsoDateTime,
): { slot: Slot } | { reason: InviteMiss } {
  const found = findSlot(grid, venueId, start);
  if (!found) return { reason: 'not_found' };
  const { state } = found.slot;
  return isBookable(state) ? { slot: found.slot } : { reason: state as InviteMiss };
}
