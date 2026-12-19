import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Me } from '@/lib/api/types';
import { queryKeys } from '@/lib/api/queryKeys';
import { createTestQueryClient } from '@/test/utils';
import { useGoogleSignIn } from './useGoogleSignIn';

const signedIn = { id: 'user-b' } as unknown as Me;

vi.mock('@/lib/api/endpoints', () => ({
  signInWithGoogle: vi.fn(() => Promise.resolve(signedIn)),
}));

describe('useGoogleSignIn', () => {
  // Security review (19 Dec 2026): on a shared reception PC another tab or a stale cache may
  // still hold the previous person's bookings or ID queue; a new sign-in must start clean.
  it('drops every cached query of the previous person before keeping the new me', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.me, { id: 'user-a' });
    queryClient.setQueryData(queryKeys.myBookings, [{ id: 'booking-of-user-a' }]);
    queryClient.setQueryData(queryKeys.admin.home, { pending_ids: 3 });
    const { result } = renderHook(() => useGoogleSignIn(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    });

    act(() => result.current.mutate('google-id-token'));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryData(queryKeys.myBookings)).toBeUndefined();
    expect(queryClient.getQueryData(queryKeys.admin.home)).toBeUndefined();
    expect(queryClient.getQueryData(queryKeys.me)).toEqual(signedIn);
  });
});
