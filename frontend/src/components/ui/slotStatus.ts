import { Ban, Check, CircleCheck, Clock, Lock, Users, type LucideIcon } from 'lucide-react';
import type { SlotState } from '@/lib/api/types';

/** What a slot looks like to the student: the server state, or "selected" while confirming. */
export type SlotDisplayState = Exclude<SlotState, 'last'> | 'selected';

export interface SlotStatusInput {
  state: SlotState;
  selected?: boolean;
  blockReason?: string | null;
}

export interface SlotStatus {
  display: SlotDisplayState;
  /** Visible short text ("Avl", "Booked", "Yours", "Closed · Practice"). */
  text: string;
  /** Extra words for screen readers (appended to the accessible name). */
  srExtra: string | null;
  icon: LucideIcon;
  actionable: boolean;
}

/**
 * Single source of the slot wording (brief §1, AU Native SPEC §4.5): always words, never colour
 * alone. One booking is the whole court (decision #61), so a time is Avl (Available), Booked by
 * someone else, yours, closed, over your limit or over — never a count of spots.
 */
export function slotStatus({ state, selected = false, blockReason }: SlotStatusInput): SlotStatus {
  const bookable = state === 'open' || state === 'last';
  const base = { srExtra: null, actionable: false } as const;

  if (selected && bookable) {
    return {
      ...base,
      display: 'selected',
      text: 'Selected',
      icon: Check,
      actionable: true,
    };
  }

  switch (state) {
    case 'open':
    case 'last':
      return {
        ...base,
        display: 'open',
        text: 'Avl',
        srExtra: 'book the whole court',
        icon: CircleCheck,
        actionable: true,
      };
    case 'full':
      return { ...base, display: 'full', text: 'Booked', srExtra: 'by someone else', icon: Users };
    case 'mine':
      return { ...base, display: 'mine', text: 'Yours', icon: Check, actionable: true };
    case 'blocked': {
      // A reason of only spaces (typed by staff) would leave "Closed ·" and a blank line.
      const reason = blockReason?.trim();
      return {
        ...base,
        display: 'blocked',
        text: reason ? `Closed · ${reason}` : 'Closed',
        icon: Ban,
      };
    }
    case 'limit':
      return {
        ...base,
        display: 'limit',
        text: 'Limit reached',
        // The limit is per sport and per day, and the day may be tomorrow (raters, 22 Dec 2026).
        srExtra: "you've used your bookings for this sport on this day",
        icon: Lock,
      };
    case 'past':
    default:
      return { ...base, display: 'past', text: 'Over', icon: Clock };
  }
}

/**
 * Accessible name for a slot cell on the board ("4 PM" column head over "Avl"): "4:00 PM, Avl,
 * Court 1, book the whole court". The visible word comes right after the time, so speech users
 * can say what they see (WCAG 2.5.3 label in name); the court is the row head, the extra words
 * say what tapping does.
 */
export function slotAccessibleName(
  time: string,
  status: SlotStatus,
  contextLabel?: string,
): string {
  return [time, status.text, contextLabel, status.srExtra].filter(Boolean).join(', ');
}

/**
 * Visual per state (AU Native board cells, 21 Dec). Also the rail's key. Avl is a white box with
 * a light border (the only boxed state, so it reads as "tap me"); yours is filled ink; selected
 * is filled AU Red; booked, closed and over are words only (over the dimmest); limit is amber.
 */
export const SLOT_STYLES: Record<SlotDisplayState, string> = {
  open: 'border-line-strong bg-white text-ink shadow-[0_1px_2px_rgba(30,34,34,0.06)] hover:border-ink',
  full: 'border-transparent bg-transparent text-dim',
  mine: 'border-ink bg-ink text-white hover:bg-charcoal',
  blocked: 'border-transparent bg-transparent text-dim',
  limit: 'border-transparent bg-transparent text-amber',
  past: 'border-transparent bg-transparent text-dim-day',
  selected: 'border-au-red bg-au-red text-white',
};

/**
 * The colour key shown beside the student board (SD01): one swatch per state, in the same
 * classes as the slot buttons, with the meaning in words.
 */
export const SLOT_KEY: ReadonlyArray<{
  display: SlotDisplayState;
  label: string;
  meaning: string;
}> = [
  { display: 'open', label: 'Available', meaning: 'book it for the whole hour' },
  { display: 'mine', label: 'Yours', meaning: 'you booked it' },
  { display: 'full', label: 'Booked', meaning: 'someone else has it' },
  { display: 'blocked', label: 'Closed', meaning: 'closed by the Sports Office, with the reason' },
  {
    display: 'limit',
    label: 'Limit reached',
    meaning: "you've used that day's bookings for the sport",
  },
  { display: 'past', label: 'Over', meaning: 'the time has passed' },
];
