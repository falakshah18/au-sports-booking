import { useMatches } from 'react-router';

/** Metadata attached to routes via `handle` in src/router.tsx. */
export interface RouteHandle {
  /** Page title: used for <title> and the staff mobile app bar. */
  title?: string;
  /** Wireframe screen IDs the route implements. */
  screens?: string[];
  /** Overrides `title` in the onboarding app bar (e.g. "Set up your account"). */
  appBarTitle?: string;
  /** Onboarding progress ("Step 1 of 2"). */
  step?: number;
  totalSteps?: number;
  /** Onboarding back button target. */
  backTo?: string;
}

/** Merged handles of all matched routes (deepest wins). */
export function useRouteHandle(): RouteHandle {
  const matches = useMatches();
  return matches.reduce<RouteHandle>(
    (merged, match) => ({ ...merged, ...((match.handle as RouteHandle | undefined) ?? {}) }),
    {},
  );
}
