import { use } from 'react';
import { can, type Permission } from './permissions';
import { SessionContext, type Session } from './sessionContext';

/** Current session. Must be used under `<SessionProvider>` (mounted by the root route). */
export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error('useSession must be used inside <SessionProvider>');
  return session;
}

/**
 * Permission check for the signed-in user (server `permissions` from `GET /me`, else the role
 * table). Use it to hide — not disable — actions: `{useCan('manage_bookings') && <Button …/>}`.
 */
export function useCan(permission: Permission): boolean {
  const { me } = useSession();
  return can(me, permission);
}
