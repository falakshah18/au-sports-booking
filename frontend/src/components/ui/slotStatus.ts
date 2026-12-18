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
  /** Visible short text ("Free", "Booked", "You booked", "Practice"). */
  text: string;
  /** Extra words for screen readers (appended to the accessible name). */
  srExtra: string | null;
  icon: LucideIcon;
  actionable: boolean;
}

/**
 * Single source of the slot wording (brief §1, wireframe A01): always words + an icon, never
 * colour alone. One booking is the whole court (decision #61), so a time is Free, Booked by
 * someone else, yours, closed, over your limit or over — never a count of spots.
 */
export function slotStatus({ state, selected = false, blockReason }: SlotStatusInput): SlotStatus {
  const bookable = state === 'open' || state === 'last';
  const base = { srExtra: null, actionable: false } as const;

  if (selected && bookable) {
    return {
      ...base,
      display: 'selected',
      text: 'Free',
      srExtra: 'selected',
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
        text: 'Free',
        srExtra: 'book the whole court',
        icon: CircleCheck,
        actionable: true,
      };
    case 'full':
      return { ...base, display: 'full', text: 'Booked', srExtra: 'by someone else', icon: Users };
    case 'mine':
      return { ...base, display: 'mine', text: 'You booked', icon: Check, actionable: true };
    case 'blocked':
      return {
        ...base,
        display: 'blocked',
        text: blockReason || 'Closed',
        srExtra: blockReason ? 'court closed' : null,
        icon: Ban,
      };
    case 'limit':
      return {
        ...base,
        display: 'limit',
        text: 'Limit reached',
        srExtra: "you've used your bookings for today",
        icon: Lock,
      };
    case 'past':
    default:
      return { ...base, display: 'past', text: 'Over', icon: Clock };
  }
}

/**
 * Accessible name for a slot: "2:00 PM, Free, Court 1, book the whole court". The visible words
 * (time, then status) come first and together, so speech users can say what they see (WCAG 2.5.3
 * label in name); the court and the extra detail follow.
 */
export function slotAccessibleName(
  time: string,
  status: SlotStatus,
  contextLabel?: string,
): string {
  return [time, status.text, contextLabel, status.srExtra].filter(Boolean).join(', ');
}

/** Visual per state — wireframe A01 "Court slots — what students see". Also the colour key. */
export const SLOT_STYLES: Record<SlotDisplayState, string> = {
  open: 'border-green-line bg-green-tint text-green hover:border-green',
  full: 'border-booked bg-booked text-slate',
  mine: 'border-au-red bg-au-red text-white hover:bg-au-red-dark',
  blocked: 'border-dashed border-blocked-line bg-blocked text-slate',
  limit: 'border-amber-line bg-amber-tint text-amber',
  past: 'border-line bg-canvas text-slate',
  selected: 'border-au-red bg-white text-au-red ring-1 ring-au-red ring-inset',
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
  { display: 'open', label: 'Free', meaning: 'tap to book the whole court' },
  { display: 'mine', label: 'Yours', meaning: 'you booked it' },
  { display: 'full', label: 'Booked', meaning: 'someone else has it' },
  { display: 'blocked', label: 'Closed', meaning: 'by the sports office (reason shown)' },
  { display: 'limit', label: 'Limit reached', meaning: "you've used today's bookings" },
  { display: 'past', label: 'Over', meaning: 'the time has passed' },
];
