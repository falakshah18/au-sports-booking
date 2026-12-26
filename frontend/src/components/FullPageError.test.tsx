import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import { FullPageError } from './FullPageError';

/*
 * F-08 (cross-browser QA, 25 Dec 2026): signed in with the service worker installed, offline,
 * reload, back online: "We couldn't load this page / You're offline" stayed until Try again was
 * tapped. TanStack's online state starts as "online" whatever the device says, so a page that
 * loaded offline never saw a change, and nothing refetched. The page now tries once more each
 * time the browser says it is back online, and only when the server never answered.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

const offline = () => new ApiError(0, 'NETWORK_ERROR', 'Failed to fetch');
const backOnline = () => act(() => void window.dispatchEvent(new Event('online')));

describe('FullPageError and the network coming back', () => {
  it.each([
    ['no network', offline()],
    ['a request that timed out', new ApiError(0, 'TIMEOUT', 'Timed out')],
  ])('%s: tries again once when the browser says it is back online', (_, error) => {
    const onRetry = vi.fn();
    render(<FullPageError error={error} onRetry={onRetry} />);
    expect(screen.getByText("We couldn't load this page")).toBeVisible();
    expect(onRetry).not.toHaveBeenCalled();

    backOnline();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('no loop: one try per "back online", none in between', async () => {
    const onRetry = vi.fn();
    render(<FullPageError error={offline()} onRetry={onRetry} />);
    backOnline();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(onRetry).toHaveBeenCalledTimes(1);
    // The network drops and comes back again: one more try.
    act(() => void window.dispatchEvent(new Event('offline')));
    backOnline();
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      'a server error (500)',
      new ApiError(500, 'SERVER_ERROR', 'Boom', undefined, { requestId: 'req-1' }),
    ],
    ['service unavailable (503)', new ApiError(503, 'SERVICE_UNAVAILABLE', 'Busy')],
    ['a refusal (403)', new ApiError(403, 'FORBIDDEN', 'No')],
    ['a bug in the page (not an API error)', new TypeError('x is undefined')],
    ['no error at all', undefined],
  ])('%s: never tried again on its own', (_, error) => {
    const onRetry = vi.fn();
    render(<FullPageError error={error} onRetry={onRetry} />);
    backOnline();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('the error changed to a server error after a try: the next "online" does nothing', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<FullPageError error={offline()} onRetry={onRetry} />);
    rerender(<FullPageError error={new ApiError(500, 'SERVER_ERROR', 'Boom')} onRetry={onRetry} />);
    backOnline();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('without onRetry, or once gone from the page, "online" is harmless', () => {
    render(<FullPageError error={offline()} />);
    expect(() => backOnline()).not.toThrow();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();

    const onRetry = vi.fn();
    const { unmount } = render(<FullPageError error={offline()} onRetry={onRetry} />);
    unmount();
    backOnline();
    expect(onRetry).not.toHaveBeenCalled();
  });
});
