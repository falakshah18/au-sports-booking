import { useEffect, useMemo, useRef } from 'react';

export interface SingleFlight {
  /**
   * Calls `start(done)` unless an earlier call is still in flight; returns whether it ran.
   * `start` begins the write and calls `done` when it settles (pass it as the mutation's
   * per-call `onSettled`).
   */
  run: (start: (done: () => void) => void) => boolean;
}

/**
 * One write at a time, decided synchronously at the tap.
 *
 * `mutation.isPending` arrives a task after `mutate()` (TanStack Query notifies on a
 * `setTimeout(0)`), so a fast second tap used to pass an `isPending` check and send the write
 * twice: two DELETEs (the second a 404 shown as an error after a success), two audit rows
 * (raters, 22 Dec 2026). A ref set before `mutate()` closes that gap.
 *
 * `pending` (the mutation's `isPending`) also releases the guard when it goes false, so a
 * `mutation.reset()` mid-flight (which drops the per-call `onSettled`) cannot leave it stuck.
 */
export function useSingleFlight(pending: boolean): SingleFlight {
  const busy = useRef(false);
  useEffect(() => {
    if (!pending) busy.current = false;
  }, [pending]);
  return useMemo(
    () => ({
      run(start) {
        if (busy.current) return false;
        busy.current = true;
        const done = () => {
          busy.current = false;
        };
        try {
          start(done);
        } catch (error) {
          done();
          throw error;
        }
        return true;
      },
    }),
    [],
  );
}
