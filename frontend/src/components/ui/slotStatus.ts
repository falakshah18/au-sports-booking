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
  /** Visible short text ("Free", "Booked", "Yours", "Closed · Practice"). */
  text: string;
  /** Extra words for screen readers (appended to the accessible name). */
  srExtra: string | null;
  icon: LucideIcon;
  actionable: boolean;
}

/**
 * Single source of the slot wording (brief §1, AU Native SPEC §4.5): always words, never colour
 * alone. One booking is the whole court (decision #61), so a time is Free, Booked by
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
        text: 'Free',
        srExtra: 'book the whole court',
        icon: CircleCheck,
        actionable: true,
      };
    case 'full':
      return { ...base, display: 'full', text: 'Booked', srExtra: 'by someone else', icon: Users };
    case 'mine':
      return { ...base, display: 'mine', text: 'Yours', icon: Check, actionable: true };
    case 'blocked':
      return {
        ...base,
        display: 'blocked',
        text: blockReason ? `Closed · ${blockReason}` : 'Closed',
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
 * Accessible name for a slot. The visible words sit together and in the order they are drawn, so
 * speech users can say what they see (WCAG 2.5.3 label in name):
 * - `time` cell (desktop board, "2:00 PM" over "Free"): "2:00 PM, Free, Court 1, book the whole
 *   court".
 * - `court` cell (an open hour on phones, "Court 1" over "Free"; the hour is the row above):
 *   "2:00 PM, Court 1, Free, book the whole court".
 */
export function slotAccessibleName(
  time: string,
  status: SlotStatus,
  contextLabel?: string,
  variant: 'time' | 'court' = 'time',
): string {
  const words =
    variant === 'court'
      ? [time, contextLabel, status.text, status.srExtra]
      : [time, status.text, contextLabel, status.srExtra];
  return words.filter(Boolean).join(', ');
}

/**
 * Visual per state (AU Native SPEC §4.5 court cells). Also the colour key. Free is a white cell
 * with an ink border and the word in green; selected is filled AU Red; yours is filled ink;
 * booked is stone; closed has a dashed border.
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
  { display: 'open', label: 'Free', meaning: 'book it for the whole hour' },
  { display: 'mine', label: 'Yours', meaning: 'you booked it' },
  { display: 'full', label: 'Booked', meaning: 'someone else has it' },
  { display: 'blocked', label: 'Closed', meaning: 'closed by the Sports Office, with the reason' },
  { display: 'limit', label: 'Limit reached', meaning: "you've used today's bookings" },
  { display: 'past', label: 'Over', meaning: 'the time has passed' },
];
