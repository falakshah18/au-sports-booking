import { Ban, Check, CircleCheck, Clock, Lock, Users, type LucideIcon } from 'lucide-react';
import type { SlotState } from '@/lib/api/types';

/** What a slot looks like to the student: the server state, or "selected" while confirming. */
export type SlotDisplayState = SlotState | 'selected';

export interface SlotStatusInput {
  state: SlotState;
  selected?: boolean;
  capacity: number;
  spotsLeft: number;
  blockReason?: string | null;
}

export interface SlotStatus {
  display: SlotDisplayState;
  /** Visible short text ("2 left", "Full", "You're in", "Practice"). */
  text: string;
  /** Extra words for screen readers (appended to the accessible name). */
  srExtra: string | null;
  /** Icon shown before the text (null when the dot meter is shown instead). */
  icon: LucideIcon | null;
  /** Show the dot meter (shared courts: open / last / selected). */
  showMeter: boolean;
  wholeCourt: boolean;
  actionable: boolean;
}

/**
 * Single source of the slot wording (brief §1, wireframe A01): always words + an icon or the dot
 * meter, never colour alone. Whole-court venues (capacity 1) say Available / Booked instead of
 * counts. "Last spot" is only shown when exactly 1 spot is really left (no fake urgency).
 */
export function slotStatus({
  state,
  selected = false,
  capacity,
  spotsLeft,
  blockReason,
}: SlotStatusInput): SlotStatus {
  const wholeCourt = capacity <= 1;
  const taken = Math.max(0, capacity - spotsLeft);
  const bookable = state === 'open' || state === 'last';
  const base = { wholeCourt, srExtra: null, showMeter: false, actionable: false } as const;

  if (selected && bookable) {
    return wholeCourt
      ? {
          ...base,
          display: 'selected',
          text: 'Available',
          srExtra: 'selected',
          icon: Check,
          actionable: true,
        }
      : {
          ...base,
          display: 'selected',
          text: `${spotsLeft} left`,
          srExtra: `selected, ${taken} of ${capacity} spots booked`,
          icon: null,
          showMeter: true,
          actionable: true,
        };
  }

  switch (state) {
    case 'open':
    case 'last':
      if (wholeCourt) {
        return {
          ...base,
          display: 'open',
          text: 'Available',
          srExtra: 'whole court',
          icon: CircleCheck,
          actionable: true,
        };
      }
      return state === 'last' && spotsLeft === 1
        ? {
            ...base,
            display: 'last',
            text: '1 left',
            srExtra: 'last spot',
            icon: null,
            showMeter: true,
            actionable: true,
          }
        : {
            ...base,
            display: 'open',
            text: `${spotsLeft} left`,
            srExtra: `${taken} of ${capacity} spots booked`,
            icon: null,
            showMeter: true,
            actionable: true,
          };
    case 'full':
      return {
        ...base,
        display: 'full',
        text: wholeCourt ? 'Booked' : 'Full',
        srExtra: wholeCourt ? null : `all ${capacity} spots booked`,
        icon: Users,
      };
    case 'mine':
      return { ...base, display: 'mine', text: "You're in", icon: Check, actionable: true };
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
 * Accessible name for a slot: "2:00 PM, 2 left, Court 1, 2 of 4 spots booked". The visible words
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
