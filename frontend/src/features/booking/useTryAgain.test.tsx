import { act, renderHook } from '@testing-library/react';
import type { MouseEvent } from 'react';
import { describe, expect, it } from 'vitest';
import { useTryAgain, type TryAgain } from './useTryAgain';

/** A TanStack result, cut down to what useTryAgain reads. */
interface FakeQuery {
  data: unknown;
  isPlaceholderData: boolean;
  isError: boolean;
  isFetching: boolean;
  errorUpdateCount: number;
  error: unknown;
  refetch: () => Promise<{ isError: boolean }>;
}

const offline = new Error('offline');
const never = () => new Promise<{ isError: boolean }>(() => {});

function result(overrides: Partial<FakeQuery>): FakeQuery {
  return {
    data: undefined,
    isPlaceholderData: false,
    isError: false,
    isFetching: false,
    errorUpdateCount: 0,
    error: null,
    refetch: never,
    ...overrides,
  };
}

/** TanStack asking again for a query that failed before: pending, fetching, the old count kept. */
const loadingAfterAnEarlierFailure = result({ isFetching: true, errorUpdateCount: 1 });
const failedNow = result({ isError: true, error: offline, errorUpdateCount: 1 });

interface Props {
  query: FakeQuery;
  k?: string;
}

function render(first: FakeQuery, key?: string) {
  const fallback = { current: null };
  return renderHook<TryAgain, Props>(({ query, k }) => useTryAgain(query, fallback, k), {
    initialProps: { query: first, k: key },
  });
}

function press(hook: ReturnType<typeof render>) {
  const button = document.createElement('button');
  document.body.append(button);
  act(() =>
    hook.result.current.tryAgain({ currentTarget: button } as unknown as MouseEvent<HTMLElement>),
  );
  return button;
}

describe('useTryAgain — only a failure this page has shown counts (round 5, student-r4-1)', () => {
  it('opened while a query that failed before (elsewhere) loads again: not failed', () => {
    const hook = render(loadingAfterAnEarlierFailure);
    expect(hook.result.current.failed).toBe(false);
  });

  it('a failure it showed stays shown while the query is asked for again, with its error', () => {
    const hook = render(failedNow);
    expect(hook.result.current.failed).toBe(true);
    hook.rerender({ query: loadingAfterAnEarlierFailure });
    expect(hook.result.current.failed).toBe(true);
    expect(hook.result.current.error).toBe(offline);
  });

  it('data of its own ends it: a later load that has not failed is not a failure', () => {
    const hook = render(failedNow);
    hook.rerender({ query: result({ data: ['a booking'], errorUpdateCount: 1 }) });
    expect(hook.result.current.failed).toBe(false);
    hook.rerender({ query: loadingAfterAnEarlierFailure });
    expect(hook.result.current.failed).toBe(false);
  });

  it('another sport or day (key): what failed before belongs to the last one', () => {
    const hook = render(failedNow, 'badminton');
    hook.rerender({ query: loadingAfterAnEarlierFailure, k: 'squash' });
    expect(hook.result.current.failed).toBe(false);
    // Back to the first one while it loads again: not failed until it fails again.
    hook.rerender({ query: loadingAfterAnEarlierFailure, k: 'badminton' });
    expect(hook.result.current.failed).toBe(false);
    hook.rerender({ query: failedNow, k: 'badminton' });
    expect(hook.result.current.failed).toBe(true);
  });

  it('Try again belongs to the key it was pressed for: another one picked meanwhile is only loading', () => {
    const hook = render(failedNow, 'table-tennis');
    press(hook);
    expect(hook.result.current.trying).toBe(true);
    hook.rerender({ query: result({ isFetching: true }), k: 'squash' });
    expect(hook.result.current.trying).toBe(false);
    expect(hook.result.current.failed).toBe(false);
  });

  it('the error it shows is never the made-up "something went wrong" one before a failure', () => {
    const hook = render(loadingAfterAnEarlierFailure);
    expect(hook.result.current.error).toBeNull();
  });
});
