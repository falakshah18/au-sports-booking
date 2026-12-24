import { useState } from 'react';

/**
 * The error a staff page's load-error notice shows, or null: only while there is nothing to show
 * (networkMode 'always': a failed refresh keeps the data on screen), and also while its "Try
 * again" runs. TanStack puts a query that has no data back to `pending` for the retry, which
 * swapped the notice for a skeleton: "Try again" vanished under focus, and a second failure came
 * back as a new notice that said nothing new (review of #354, round 3). Check it before
 * `isPending`.
 */
export function useLoadError(query: {
  data: unknown;
  error: unknown;
  errorUpdateCount: number;
}): unknown {
  const [last, setLast] = useState<unknown>(null);
  if (query.error && query.error !== last) setLast(query.error);
  if (query.data !== undefined) return null;
  if (query.error) return query.error;
  return query.errorUpdateCount > 0 ? last : null;
}
