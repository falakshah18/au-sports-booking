import { CircleCheck } from 'lucide-react';
import { useToast } from '@/components/ui';
import type { RosterPlayer } from '@/lib/api/types';
import { firstName, playerName } from './boardModel';
import { useOverrideBooking } from './queries';

/**
 * Cancel-with-reason for one booking. Lives at page level so the toast still shows after the
 * booking panel/sheet is closed.
 */
export function useRosterActions() {
  const toast = useToast();
  const override = useOverrideBooking();

  /** Throws on failure so the cancel sheet can show the problem next to the form. */
  async function cancelBooking(player: RosterPlayer, reason: string) {
    await override.mutateAsync({ bookingId: player.booking_id, action: 'CANCEL', reason });
    toast.show({
      message: `Booking cancelled. ${firstName(playerName(player))} will get an email.`,
      icon: CircleCheck,
      tone: 'success',
    });
  }

  return { cancelBooking };
}

export type RosterActions = ReturnType<typeof useRosterActions>;
