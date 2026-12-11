import { createContext } from 'react';
import type { Me, Role } from '@/lib/api/types';

export type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'error';

export interface Session {
  status: SessionStatus;
  /** The signed-in user (null while loading, when signed out, or on error). */
  me: Me | null;
  role: Role | null;
  isStaff: boolean;
  /** Error from `GET /me` when status is 'error' (network/server problem). */
  error: unknown;
  /** POST /auth/logout, clear all cached data, go to /login. */
  signOut: () => Promise<void>;
  /** Re-fetch `GET /me` (e.g. after onboarding or when an approval may have happened). */
  refresh: () => Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);
