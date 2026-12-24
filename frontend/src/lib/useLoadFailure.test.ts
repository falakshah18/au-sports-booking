import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useLoadFailure } from './useLoadFailure';

/** What a staff page's notice shows: the merged hook's error (useLoadError before it). */
const useLoadError = (query: Parameters<typeof useLoadFailure>[0], key?: string) =>
  useLoadFailure(query, key).error;

/* Review of #354, round 3: the load-error notice of a staff page, kept while its retry runs. */
interface Q {
  data: unknown;
  error: unknown;
  errorUpdateCount: number;
  isPlaceholderData?: boolean;
}

/** A TanStack result as the hook gets it: errorUpdateCount is there, and ignored (round 5). */
const q = (result: Q): Q => result;

describe('useLoadFailure: the error a load-error notice shows', () => {
  const failure = new Error('offline');
  const start: Q = { data: undefined, error: failure, errorUpdateCount: 1 };

  it('the first load: nothing to show, no error', () => {
    const { result } = renderHook(() =>
      useLoadError(q({ data: undefined, error: null, errorUpdateCount: 0 })),
    );
    expect(result.current).toBeNull();
  });

  it('a failed first load: its error', () => {
    const { result } = renderHook(() =>
      useLoadError(q({ data: undefined, error: failure, errorUpdateCount: 1 })),
    );
    expect(result.current).toBe(failure);
  });

  it('while the retry runs (TanStack clears the error): still the last error', () => {
    const { result, rerender } = renderHook((q: Q) => useLoadError(q), {
      initialProps: start,
    });
    rerender({ data: undefined, error: null, errorUpdateCount: 1 });
    expect(result.current).toBe(failure);
  });

  it('data on screen (a failed refresh keeps it): no load error', () => {
    const { result } = renderHook(() =>
      useLoadError(q({ data: { items: [] }, error: failure, errorUpdateCount: 2 })),
    );
    expect(result.current).toBeNull();
  });

  it('the retry works: no load error', () => {
    const { result, rerender } = renderHook((q: Q) => useLoadError(q), {
      initialProps: start,
    });
    rerender({ data: [], error: null, errorUpdateCount: 1 });
    expect(result.current).toBeNull();
  });

  it("the previous filter's rows (keepPreviousData) while a failed filter retries: still the error", () => {
    const { result, rerender } = renderHook((q: Q) => useLoadError(q), { initialProps: start });
    rerender({ data: [1, 2], error: null, errorUpdateCount: 1, isPlaceholderData: true });
    expect(result.current).toBe(failure);
  });

  it("the previous filter's rows while a new filter loads for the first time: no error", () => {
    const { result } = renderHook(() =>
      useLoadError(q({ data: [1, 2], error: null, errorUpdateCount: 0, isPlaceholderData: true })),
    );
    expect(result.current).toBeNull();
  });

  /*
   * Round 5 (from student-r4-1): what this hook remembers belongs to one query key. It kept one
   * error for every key, so going back to a filter that had failed earlier showed that error
   * (maybe another filter's) while it loaded again.
   */
  describe('keyed: the notice belongs to the key it failed for', () => {
    interface K extends Q {
      k: string;
    }
    const run = (initial: K) =>
      renderHook(({ k, ...q }: K) => useLoadError(q, k), { initialProps: initial });
    const other = new Error('server error');

    it('another filter, loading with the old rows: no notice', () => {
      const { result, rerender } = run({ ...start, k: 'played' });
      expect(result.current).toBe(failure);
      rerender({
        k: 'cancelled',
        data: [1],
        error: null,
        errorUpdateCount: 0,
        isPlaceholderData: true,
      });
      expect(result.current).toBeNull();
    });

    it('back to the filter that failed before, while it loads again: no notice', () => {
      const { result, rerender } = run({ ...start, k: 'played' });
      rerender({ k: 'cancelled', data: [1], error: null, errorUpdateCount: 0 });
      // TanStack kept the count for "played", and fills in "cancelled"'s rows meanwhile.
      rerender({
        k: 'played',
        data: [1],
        error: null,
        errorUpdateCount: 1,
        isPlaceholderData: true,
      });
      expect(result.current).toBeNull();
      rerender({ k: 'played', data: undefined, error: null, errorUpdateCount: 1 });
      expect(result.current).toBeNull();
    });

    it("it fails again there: that key's new error, not another key's", () => {
      const { result, rerender } = run({ ...start, k: 'played' });
      rerender({ k: 'cancelled', data: undefined, error: other, errorUpdateCount: 1 });
      expect(result.current).toBe(other);
      rerender({ k: 'played', data: undefined, error: null, errorUpdateCount: 1 });
      expect(result.current).toBeNull();
      rerender({ k: 'played', data: undefined, error: failure, errorUpdateCount: 2 });
      expect(result.current).toBe(failure);
    });

    it('opened while a request that failed before (another visit) runs again: loading, no notice', () => {
      const { result } = run({ k: '', data: undefined, error: null, errorUpdateCount: 3 });
      expect(result.current).toBeNull();
    });

    it('the same key: kept through any refetch until its own data comes in', () => {
      const { result, rerender } = run({ ...start, k: 'a' });
      rerender({ k: 'a', data: [9], error: null, errorUpdateCount: 1, isPlaceholderData: true });
      expect(result.current).toBe(failure);
      rerender({ k: 'a', data: [1], error: null, errorUpdateCount: 1 });
      expect(result.current).toBeNull();
      // Its own data is in: a later failed refresh keeps the rows (networkMode 'always').
      rerender({ k: 'a', data: [1], error: other, errorUpdateCount: 2 });
      expect(result.current).toBeNull();
    });
  });
});
