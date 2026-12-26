import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { clearOnboardingDraft } from '@/features/onboarding/draft';
import { logout, resetLocationRequirement } from '@/lib/api/endpoints';
import { useMe } from '@/lib/api/queries';
import { queryKeys } from '@/lib/api/queryKeys';
import { rememberSignedIn } from '@/lib/api/sessionHint';
import { isStaffRole } from '@/lib/api/types';
import { announceSignedOut } from './crossTab';
import { SessionContext, type Session } from './sessionContext';
import { useSessionEvents } from './useSessionEvents';

/**
 * Loads `GET /me` and exposes the session. Mounted inside the router (root route) so it can
 * navigate. See `useSessionEvents` for 401/403 handling.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const meQuery = useMe();

  useSessionEvents();

  const signOut = useCallback(async () => {
    try {
      await logout();
    } catch {
      // Even if the request fails, drop local state so the user is signed out here.
    }
    resetLocationRequirement();
    queryClient.clear();
    queryClient.setQueryData(queryKeys.me, null);
    clearOnboardingDraft();
    // The other open tabs go to sign-in too, instead of showing this user's pages (F-07).
    announceSignedOut();
    await navigate('/login', { replace: true });
  }, [navigate, queryClient]);

  const { data, status: queryStatus, error, refetch } = meQuery;

  // The "signed in" flag that lets the production app skip `GET /me` for signed-out visitors
  // (`hasSessionHint`): set once a user is known (sign-in, `GET /me`), cleared when the session
  // ends (sign-out, a 401). Left alone while loading or after a network error.
  useEffect(() => {
    if (data) rememberSignedIn(true);
    else if (data === null) rememberSignedIn(false);
  }, [data]);

  const refresh = useCallback(async () => {
    await refetch();
  }, [refetch]);

  const session = useMemo<Session>(() => {
    const me = data ?? null;
    let status: Session['status'];
    if (queryStatus === 'pending') status = 'loading';
    else if (queryStatus === 'error' && data === undefined) status = 'error';
    else status = me ? 'authenticated' : 'unauthenticated';
    return {
      status,
      me,
      role: me?.role ?? null,
      isStaff: isStaffRole(me?.role),
      error: status === 'error' ? error : null,
      signOut,
      refresh,
    };
  }, [data, queryStatus, error, signOut, refresh]);

  return <SessionContext value={session}>{children}</SessionContext>;
}
