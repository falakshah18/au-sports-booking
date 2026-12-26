import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useLoadFailure, type RetryResult } from './useLoadFailure';

/*
 * `refetch` is optional in FailingQuery (useLoadFailure.ts says what happens without it). Every
 * page passes a TanStack query, which always has one; this keeps the comment's claim true.
 */
describe('useLoadFailure without a refetch', () => {
  it('shows the failure, and Try again sends nothing and answers null', async () => {
    // One object, as TanStack keeps one result between renders.
    const query = { data: undefined, error: new Error('offline'), errorUpdatedAt: 1 };
    const { result } = renderHook(() => useLoadFailure(query));
    expect(result.current.failed).toBe(true);
    let outcome!: Promise<RetryResult | null>;
    act(() => {
      outcome = result.current.tryAgain();
    });
    expect(await outcome).toBeNull();
    expect(result.current.trying).toBe(false);
    expect(result.current.failedAgain).toBe(false);
  });
});
