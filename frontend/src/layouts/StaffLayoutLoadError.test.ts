import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useLoadError } from './StaffLayoutLoadError';

/* Review of #354, round 3: the load-error notice of a staff page, kept while its retry runs. */
interface Q {
  data: unknown;
  error: unknown;
  errorUpdateCount: number;
}

describe('useLoadError', () => {
  const failure = new Error('offline');
  const start: Q = { data: undefined, error: failure, errorUpdateCount: 1 };

  it('the first load: nothing to show, no error', () => {
    const { result } = renderHook(() =>
      useLoadError({ data: undefined, error: null, errorUpdateCount: 0 }),
    );
    expect(result.current).toBeNull();
  });

  it('a failed first load: its error', () => {
    const { result } = renderHook(() =>
      useLoadError({ data: undefined, error: failure, errorUpdateCount: 1 }),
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
      useLoadError({ data: { items: [] }, error: failure, errorUpdateCount: 2 }),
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
});
