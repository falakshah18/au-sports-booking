import { useState } from 'react';

/**
 * The error a staff page's load-error notice shows, or null: only while there is nothing to show
 * (networkMode 'always': a failed refresh keeps the data on screen), and also while its "Try
 * again" runs. TanStack puts a query that has no data back to `pending` for the retry, which
 * swapped the notice for a skeleton: "Try again" vanished under focus, and a second failure came
 * back as a new notice that said nothing new (review of #354, round 3). The same for automatic
 * refetches (polling, reconnect, window focus) and keepPreviousData (round 4). Check it before
 * `isPending`, and before showing placeholder rows.
 */
export function useLoadError(query: {
  data: unknown;
  error: unknown;
  errorUpdateCount: number;
  isPlaceholderData?: boolean;
}): unknown {
  const [last, setLast] = useState<unknown>(null);
  if (query.error && query.error !== last) setLast(query.error);
  // Placeholder data (keepPreviousData) is the previous filter's or page's rows, not this one's:
  // after this one failed, its retry showed those rows instead of the notice (round 4,
  // staff-r3-3, r3-10). A filter change that has not failed still shows them while it loads.
  if (query.data !== undefined && !query.isPlaceholderData) return null;
  if (query.error) return query.error;
  return query.errorUpdateCount > 0 ? last : null;
}
