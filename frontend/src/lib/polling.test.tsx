import { onlineManager, QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, render, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { SessionContext } from '@/auth/sessionContext';
import { ToastProvider } from '@/components/ui';
import { EmailProblems } from '@/features/audit/EmailProblems';
import { PENDING_RECHECK_MS, useMeRecheck } from '@/features/onboarding/queries';
import { useTodayBoard } from '@/features/today/queries';
import { useFilterCounts, useUserList } from '@/features/verifications/queries';
import { ApiError } from '@/lib/api/client';
import * as endpoints from '@/lib/api/endpoints';
import { useSlots, useStaffHomeSummary } from '@/lib/api/queries';
import {
  POLL_SLOTS_MS,
  POLL_STAFF_LIVE_MS,
  POLL_STAFF_QUEUE_MS,
  POLL_STAFF_SUMMARY_MS,
} from '@/lib/constants';
import { pollWhileOnline, useOnline, usePollWhileOnline } from '@/lib/polling';
import { createQueryClient } from '@/lib/queryClient';
import { makeMe, makeSession } from '@/test/utils';

/*
 * Review of #354 (23 Dec 2026): with `networkMode: 'always'` (offline actions fail at once), every
 * polled query kept firing while the device was offline: the Book board failed every 15 s, each
 * failure retried once, and the page flipped between error states. Polling now pauses while
 * offline and picks up again, with one refetch, when the device is back online.
 */

vi.mock('@/lib/api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof endpoints>();
  return {
    ...actual,
    getSlots: vi.fn(),
    getStaffHome: vi.fn(),
    getTodayBoard: vi.fn(),
    getMe: vi.fn(),
    listUsers: vi.fn(),
    getEmailOutboxSummary: vi.fn(),
  };
});

/** Like the network: answers while online, fails at once offline (as `apiFetch` does). */
function answerWhileOnline<T>(mock: unknown, data: T) {
  (mock as Mock).mockImplementation(() =>
    onlineManager.isOnline()
      ? Promise.resolve(data)
      : Promise.reject(new ApiError(0, 'NETWORK_ERROR', 'Failed to fetch')),
  );
}

const SUMMARY = {
  pending: 0,
  due_now: 0,
  oldest_due_at: null,
  sent_last_24h: 0,
  daily_limit: 400,
  failed_last_7_days: 0,
  jobs: [],
};

beforeEach(() => {
  answerWhileOnline(endpoints.getSlots, { courts: [] });
  answerWhileOnline(endpoints.getStaffHome, { pending_verifications: 0 });
  answerWhileOnline(endpoints.getTodayBoard, { venues: [] });
  answerWhileOnline(endpoints.getMe, makeMe({ verification_status: 'PENDING' }));
  answerWhileOnline(endpoints.listUsers, { items: [], total: 0, page: 1, page_size: 25 });
  answerWhileOnline(endpoints.getEmailOutboxSummary, SUMMARY);
});

afterEach(() => {
  onlineManager.setOnline(true);
  vi.clearAllMocks();
  vi.useRealTimers();
});

function wrapperFor(client: QueryClient) {
  const session = makeSession(makeMe({ role: 'super_admin' }));
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <ToastProvider>
          <SessionContext value={session}>{children}</SessionContext>
        </ToastProvider>
      </QueryClientProvider>
    );
  };
}

interface PolledCase {
  name: string;
  interval: number;
  request: () => unknown;
  mount: (wrapper: ReturnType<typeof wrapperFor>) => void;
}

const hook =
  (use: () => unknown) =>
  (wrapper: ReturnType<typeof wrapperFor>): void => {
    renderHook(use, { wrapper });
  };

/** Every query in the app with a `refetchInterval`. */
const POLLED: PolledCase[] = [
  {
    name: 'Book: the slot grid',
    interval: POLL_SLOTS_MS,
    request: () => endpoints.getSlots,
    mount: hook(() => useSlots(1, '2026-12-11')),
  },
  {
    name: 'Staff Home and the ID checks badge',
    interval: POLL_STAFF_SUMMARY_MS,
    request: () => endpoints.getStaffHome,
    mount: hook(() => useStaffHomeSummary()),
  },
  {
    name: 'the staff Today board',
    interval: POLL_STAFF_LIVE_MS,
    request: () => endpoints.getTodayBoard,
    mount: hook(() => useTodayBoard()),
  },
  {
    name: 'the waiting page re-checking /me',
    interval: PENDING_RECHECK_MS,
    request: () => endpoints.getMe,
    mount: hook(() => useMeRecheck()),
  },
  {
    name: 'the ID checks waiting queue',
    interval: POLL_STAFF_QUEUE_MS,
    request: () => endpoints.listUsers,
    mount: hook(() => useUserList({ status: 'PENDING' })),
  },
  {
    name: 'the email problems summary (Activity log)',
    interval: 60_000,
    request: () => endpoints.getEmailOutboxSummary,
    mount: (wrapper) => {
      render(<EmailProblems />, { wrapper });
    },
  },
];

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('polling pauses while offline and resumes when back online', () => {
  it.each(POLLED)(
    '$name: polls online, sends nothing offline, refetches once back online, then polls again',
    async ({ interval, request, mount }) => {
      vi.useFakeTimers();
      const client = createQueryClient();
      mount(wrapperFor(client));
      const calls = () => (request() as Mock).mock.calls.length;

      await advance(0);
      expect(calls()).toBe(1);
      await advance(interval);
      expect(calls()).toBe(2); // online, it polls

      act(() => onlineManager.setOnline(false));
      await advance(interval * 4 + 1_000);
      expect(calls()).toBe(2); // offline: not one request (no failure, no retry)

      act(() => onlineManager.setOnline(true));
      await advance(0);
      expect(calls()).toBe(3); // back online: refreshed straight away
      await advance(interval);
      expect(calls()).toBe(4); // and polling picks up again
    },
  );

  it('the ID checks filter chips (the waiting queue among them) stop polling offline too', async () => {
    vi.useFakeTimers();
    const client = createQueryClient();
    renderHook(() => useFilterCounts(''), { wrapper: wrapperFor(client) });
    await advance(0);
    const first = (endpoints.listUsers as Mock).mock.calls.length;
    expect(first).toBeGreaterThan(0);
    await advance(POLL_STAFF_QUEUE_MS);
    const polled = (endpoints.listUsers as Mock).mock.calls.length;
    expect(polled).toBeGreaterThan(first); // the PENDING chip polls

    act(() => onlineManager.setOnline(false));
    await advance(POLL_STAFF_QUEUE_MS * 4);
    expect((endpoints.listUsers as Mock).mock.calls.length).toBe(polled);
  });
});

describe('pollWhileOnline (unit)', () => {
  it('is the interval while online and false while offline, read each time it is asked', () => {
    const interval = pollWhileOnline(15_000);
    expect(interval()).toBe(15_000);
    onlineManager.setOnline(false);
    expect(interval()).toBe(false);
    onlineManager.setOnline(true);
    expect(interval()).toBe(15_000);
  });

  it.each<number | false | undefined>([0, -5, Number.NaN, false, undefined])(
    'never polls for %s',
    (ms) => {
      expect(pollWhileOnline(ms)()).toBe(false);
    },
  );

  it('useOnline and usePollWhileOnline re-render the caller when the network changes', () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return { online: useOnline(), interval: usePollWhileOnline(30_000)() };
    });
    expect(result.current).toEqual({ online: true, interval: 30_000 });
    const before = renders;
    act(() => onlineManager.setOnline(false));
    expect(result.current).toEqual({ online: false, interval: false });
    expect(renders).toBeGreaterThan(before);
    act(() => onlineManager.setOnline(true));
    expect(result.current).toEqual({ online: true, interval: 30_000 });
  });
});

describe('a failing API is polled less, not more', () => {
  const failing = () => Promise.reject(new ApiError(503, 'SERVER_ERROR', 'down'));

  it.each(POLLED)(
    '$name: one try and its retry, then four intervals of quiet; back to normal after a success',
    async ({ interval, request, mount }) => {
      vi.useFakeTimers();
      mount(wrapperFor(createQueryClient()));
      const mock = () => request() as Mock;
      await advance(0);
      const healthy = mock().getMockImplementation()!;
      mock().mockImplementation(failing);
      mock().mockClear();

      await advance(interval + 2_000); // the next poll fails, and so does its retry
      expect(mock()).toHaveBeenCalledTimes(2);
      await advance(interval * 3); // still failing: nothing more
      expect(mock()).toHaveBeenCalledTimes(2);

      mock().mockImplementation(healthy);
      await advance(interval); // the slowed poll arrives and succeeds
      expect(mock()).toHaveBeenCalledTimes(3);
      await advance(interval); // and the normal pace is back
      expect(mock()).toHaveBeenCalledTimes(4);
    },
  );

  it('is four times the interval while the last answer was an error', () => {
    const interval = pollWhileOnline(15_000);
    expect(interval({ state: { status: 'error' } })).toBe(60_000);
    expect(interval({ state: { status: 'success' } })).toBe(15_000);
    expect(interval({ state: { status: 'pending' } })).toBe(15_000);
    expect(pollWhileOnline(false)({ state: { status: 'error' } })).toBe(false);
    onlineManager.setOnline(false);
    expect(interval({ state: { status: 'error' } })).toBe(false);
  });
});

describe('polling and the network: break it', () => {
  it('a flapping network does not stack timers: one poll per interval afterwards', async () => {
    vi.useFakeTimers();
    renderHook(() => useSlots(1, '2026-12-11'), { wrapper: wrapperFor(createQueryClient()) });
    await advance(0);
    for (let i = 0; i < 6; i += 1) {
      act(() => onlineManager.setOnline(false));
      await advance(300);
      act(() => onlineManager.setOnline(true));
      await advance(300);
    }
    // 3.6 s of flapping: the data stayed fresh (5 s), so no reconnect refetch at all.
    const settled = (endpoints.getSlots as Mock).mock.calls.length;
    expect(settled).toBe(1);
    await advance(POLL_SLOTS_MS);
    expect((endpoints.getSlots as Mock).mock.calls.length).toBe(settled + 1);
    await advance(POLL_SLOTS_MS);
    expect((endpoints.getSlots as Mock).mock.calls.length).toBe(settled + 2);
  });

  it('offline from the start: one attempt that fails (the page can say so), then quiet, then it loads', async () => {
    vi.useFakeTimers();
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useSlots(1, '2026-12-11'), {
      wrapper: wrapperFor(createQueryClient()),
    });
    await advance(0);
    await advance(2_000); // the one retry of a network error
    expect(result.current.isError).toBe(true);
    const attempts = (endpoints.getSlots as Mock).mock.calls.length;
    expect(attempts).toBeLessThanOrEqual(2);
    await advance(POLL_SLOTS_MS * 5);
    expect((endpoints.getSlots as Mock).mock.calls.length).toBe(attempts);

    act(() => onlineManager.setOnline(true));
    await advance(0);
    expect(result.current.data).toEqual({ courts: [] });
    expect(result.current.isError).toBe(false);
  });

  it('a poll that fails while online is not mistaken for offline: polling carries on', async () => {
    vi.useFakeTimers();
    (endpoints.getSlots as Mock).mockRejectedValue(new ApiError(503, 'SERVER_ERROR', 'down'));
    renderHook(() => useSlots(1, '2026-12-11'), { wrapper: wrapperFor(createQueryClient()) });
    await advance(0);
    await advance(2_000);
    const first = (endpoints.getSlots as Mock).mock.calls.length;
    await advance(POLL_SLOTS_MS * 4 + 2_000); // the slower pace of a failing API
    expect((endpoints.getSlots as Mock).mock.calls.length).toBeGreaterThan(first);
  });

  it('a hidden tab still never polls, online or offline', async () => {
    vi.useFakeTimers();
    const { focusManager } = await import('@tanstack/react-query');
    renderHook(() => useSlots(1, '2026-12-11'), { wrapper: wrapperFor(createQueryClient()) });
    await advance(0);
    focusManager.setFocused(false);
    await advance(POLL_SLOTS_MS * 3);
    act(() => onlineManager.setOnline(false));
    act(() => onlineManager.setOnline(true));
    await advance(POLL_SLOTS_MS * 3);
    // Back online refetches the stale grid once (TanStack does that even in a hidden tab); no polls.
    expect((endpoints.getSlots as Mock).mock.calls.length).toBeLessThanOrEqual(2);
    focusManager.setFocused(undefined);
  });
});
