import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONES, stubDevice } from '@/test/device';
import {
  installSheet as sheet,
  passTime as wait,
  renderInstallSheetAt as renderAt,
} from '@/test/install';
import { SHOWN_THIS_SESSION_KEY } from './installMemory';
import { requestInstallSheet } from './installPrompt';
import { INSTALL_SHEET_DELAY_MS } from './InstallSheet';

/*
 * Verification of a371e5f2 (25 Dec 2026), FRONTEND-15: the card's code is a separate file, loaded
 * only when the card is due. If that file cannot load (offline before it was ever cached, or a
 * stale deploy), the page must carry on without the card: never the app's error page, and not a
 * new try (and a new failure) on every visit to Book a court or the staff home in that session.
 */
vi.mock('./InstallSheetPanel', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});

const failed = () => screen.queryByText(/Unexpected Application Error/i);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-22T10:00:00+05:30') });
  stubDevice(PHONES.iphone);
  // React reports the error it caught; the test is about what the page does next.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the card cannot load (FRONTEND-15)', () => {
  it('Book a court stays on screen, without the card', async () => {
    renderAt('/book');
    await wait(INSTALL_SHEET_DELAY_MS);
    await wait(0);
    expect(failed()).toBeNull();
    expect(screen.getByRole('heading', { name: 'Book a court' })).toBeInTheDocument();
    expect(sheet()).toBeNull();
  });

  it('is not tried again on the next visit to a home page in that session', async () => {
    const { router } = renderAt('/book');
    await wait(INSTALL_SHEET_DELAY_MS);
    await wait(0);
    // Counted as this session's one ask: the next home page does not load it again.
    expect(sessionStorage.getItem(SHOWN_THIS_SESSION_KEY)).toBe('1');
    await act(() => router.navigate('/my-bookings'));
    await act(() => router.navigate('/book'));
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    expect(failed()).toBeNull();
    expect(screen.getByRole('heading', { name: 'Book a court' })).toBeInTheDocument();
  });

  it('the sign-in page carries on too, also when "Install the app" asks for it again', async () => {
    const { router } = renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    await wait(0);
    expect(failed()).toBeNull();
    act(() => requestInstallSheet());
    await wait(0);
    expect(failed()).toBeNull();
    await act(() => router.navigate('/book'));
    await act(() => router.navigate('/login'));
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    expect(failed()).toBeNull();
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
