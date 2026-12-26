import { act, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONES, stubDevice } from '@/test/device';
import {
  installSheet as sheet,
  passTime as wait,
  renderInstallSheetAt as renderAt,
} from '@/test/install';
import { loadInstallCardAfreshForTests, requestInstallSheet } from './installPrompt';
import type * as PanelModule from './InstallSheetPanel';
import { INSTALL_SHEET_DELAY_MS } from './InstallSheet';

/*
 * QA 25 Dec 2026, after FRONTEND-15: when the card's code failed to load (offline before it was
 * cached, a stale deploy), the card was left out for the page's life, so "Install the app" in the
 * sign-in footer then did nothing at all. Shown by itself it still never tries again (FRONTEND-15);
 * asked for, each tap tries to load it once more, and if that fails too a short message says so.
 */
const panel = vi.hoisted(() => ({
  failNext: 0,
  loads: 0,
  actual: null as typeof PanelModule | null,
}));

// Each load of the card's code: the next `failNext` fail as an offline browser's would.
vi.mock('./loadInstallSheetPanel', () => ({
  loadInstallSheetPanel: () => {
    panel.loads += 1;
    if (panel.failNext > 0) {
      panel.failNext -= 1;
      return Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
    }
    return Promise.resolve(panel.actual!);
  },
}));

const COULD_NOT_LOAD = /Couldn.t load the install steps/;
const message = () => screen.queryByText(COULD_NOT_LOAD);
const appError = () => screen.queryByText(/Unexpected Application Error/i);

/** The sign-in page on an iPhone, with the card's code failing to load as it shows by itself. */
async function signInPageWithFailedCard() {
  const view = renderAt('/login');
  await wait(INSTALL_SHEET_DELAY_MS);
  await wait(0);
  expect(sheet()).toBeNull();
  expect(appError()).toBeNull();
  return view;
}

/** "Install the app" in the sign-in footer (on an iPhone: it asks for the steps card). */
async function tapInstallTheApp() {
  // Async: the card's code starts loading inside the act and settles there.
  await act(async () => {
    requestInstallSheet();
    await vi.advanceTimersByTimeAsync(0);
  });
  await wait(0);
  // React shows content that waited behind a fallback at most every 300 ms.
  await wait(500);
}

// The card's real code, loaded once (with real time): each load above then settles in a tick.
beforeAll(async () => {
  panel.actual = await vi.importActual<typeof PanelModule>('./InstallSheetPanel');
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00+05:30') });
  stubDevice(PHONES.iphone);
  panel.failNext = 0;
  panel.loads = 0;
  // Each test loads the card's code afresh (the last one may have loaded it, or failed to).
  loadInstallCardAfreshForTests();
  // React reports the load error it caught; the tests are about what the page does next.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe('"Install the app" after the card could not load', () => {
  it('tries once more on the tap, and shows the card when the code loads now', async () => {
    panel.failNext = 1;
    await signInPageWithFailedCard();
    expect(panel.loads).toBe(1);
    await tapInstallTheApp();
    expect(panel.loads).toBe(2);
    expect(sheet()).toBeInTheDocument();
    expect(message()).toBeNull();
  });

  it('says so briefly when it still cannot load, and the next tap tries again', async () => {
    panel.failNext = 2;
    await signInPageWithFailedCard();
    await tapInstallTheApp();
    expect(panel.loads).toBe(2);
    expect(sheet()).toBeNull();
    expect(appError()).toBeNull();
    expect(message()).toBeInTheDocument();
    expect(message()).toHaveTextContent(/Check your connection and try again\./);
    // One try per tap: nothing more is loaded until the next tap.
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    expect(panel.loads).toBe(2);
    await tapInstallTheApp();
    expect(panel.loads).toBe(3);
    expect(sheet()).toBeInTheDocument();
    // The card is here: the message that it could not load goes.
    expect(message()).toBeNull();
  });

  it('a second failed tap shows one message, not two', async () => {
    panel.failNext = 3;
    await signInPageWithFailedCard();
    await tapInstallTheApp();
    await tapInstallTheApp();
    expect(panel.loads).toBe(3);
    expect(screen.getAllByText(COULD_NOT_LOAD)).toHaveLength(1);
  });

  it('shown by itself it never tries again (FRONTEND-15): no new load and no message', async () => {
    panel.failNext = 1;
    const { router } = await signInPageWithFailedCard();
    await act(() => router.navigate('/book'));
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    await act(() => router.navigate('/login'));
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    expect(panel.loads).toBe(1);
    expect(sheet()).toBeNull();
    expect(message()).toBeNull();
  });

  it('once a tap has loaded it, the card shows by itself again on the next visit', async () => {
    panel.failNext = 1;
    const { router } = await signInPageWithFailedCard();
    await tapInstallTheApp();
    expect(sheet()).toBeInTheDocument();
    await act(() => router.navigate('/book'));
    await act(() => router.navigate('/login'));
    await wait(INSTALL_SHEET_DELAY_MS);
    await wait(0);
    expect(sheet()).toBeInTheDocument();
    expect(panel.loads).toBe(2);
  });
});
