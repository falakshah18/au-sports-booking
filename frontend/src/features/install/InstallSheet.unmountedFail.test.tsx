import { act, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONES, stubDevice } from '@/test/device';
import {
  installSheet as sheet,
  passTime as wait,
  renderInstallSheetAt as renderAt,
} from '@/test/install';
import {
  getInstallState,
  loadInstallCardAfreshForTests,
  requestInstallSheet,
} from './installPrompt';
import type * as PanelModule from './InstallSheetPanel';
import { INSTALL_SHEET_DELAY_MS } from './InstallSheet';

/*
 * QA 25 Dec 2026, round 2 (f-3): a failed load of the card's code was only recorded by the error
 * boundary that rendered it. If the load failed while no page showed the card (the person had
 * moved on to a page without it), the failure was never recorded: the next "Install the app" tap
 * reused the dead load, made no request, and said at once "Couldn't load the install steps". Now
 * the failure is recorded when the load fails, so that tap loads the code afresh; nothing is said
 * at the moment it fails (nobody asked for the card then).
 */
const panel = vi.hoisted(() => ({
  loads: 0,
  /** The next loads: 'hold' waits for `settle`, 'fail' fails at once, else it loads. */
  plan: [] as ('hold' | 'fail' | 'load')[],
  settle: null as null | ((outcome: 'fail' | 'load') => void),
  actual: null as typeof PanelModule | null,
}));

vi.mock('./loadInstallSheetPanel', () => ({
  loadInstallSheetPanel: () => {
    panel.loads += 1;
    const step = panel.plan.shift() ?? 'load';
    const failure = () => new TypeError('Failed to fetch dynamically imported module');
    if (step === 'fail') return Promise.reject(failure());
    if (step === 'load') return Promise.resolve(panel.actual!);
    return new Promise<typeof PanelModule>((resolve, reject) => {
      panel.settle = (outcome) => (outcome === 'fail' ? reject(failure()) : resolve(panel.actual!));
    });
  },
}));

const COULD_NOT_LOAD = /Couldn.t load the install steps/;
const message = () => screen.queryByText(COULD_NOT_LOAD);

async function tapInstallTheApp() {
  await act(async () => {
    requestInstallSheet();
    await vi.advanceTimersByTimeAsync(0);
  });
  await wait(0);
  await wait(500);
}

/**
 * The sign-in page on an iPhone: the card comes due and its code starts loading (slow network),
 * then the person opens a page without the card, and the load fails there.
 */
async function loadFailsWhileNoCardIsShown() {
  panel.plan = ['hold'];
  const view = renderAt('/login');
  await wait(INSTALL_SHEET_DELAY_MS);
  await wait(0);
  expect(panel.loads).toBe(1);
  expect(sheet()).toBeNull();
  await act(() => view.router.navigate('/my-bookings'));
  await act(async () => {
    panel.settle!('fail');
    await vi.advanceTimersByTimeAsync(0);
  });
  await wait(0);
  return view;
}

beforeAll(async () => {
  panel.actual = await vi.importActual<typeof PanelModule>('./InstallSheetPanel');
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00+05:30') });
  stubDevice(PHONES.iphone);
  panel.loads = 0;
  panel.plan = [];
  panel.settle = null;
  loadInstallCardAfreshForTests();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the card's code fails to load while no page shows the card", () => {
  it('says nothing at that moment', async () => {
    await loadFailsWhileNoCardIsShown();
    expect(message()).toBeNull();
    expect(sheet()).toBeNull();
    // The request (none here) is left alone: nothing was asked for.
    expect(getInstallState().requested).toBe(false);
  });

  it('the next "Install the app" tap loads the code afresh and shows the card', async () => {
    const { router } = await loadFailsWhileNoCardIsShown();
    await act(() => router.navigate('/login'));
    // Within the 4 s before the card would come due by itself.
    await wait(1000);
    await tapInstallTheApp();
    expect(panel.loads).toBe(2);
    expect(sheet()).toBeInTheDocument();
    expect(message()).toBeNull();
  });

  it('if the fresh load fails too, the tap says so (once), and the next tap tries again', async () => {
    const { router } = await loadFailsWhileNoCardIsShown();
    await act(() => router.navigate('/login'));
    panel.plan = ['fail'];
    await tapInstallTheApp();
    expect(panel.loads).toBe(2);
    expect(sheet()).toBeNull();
    expect(screen.getAllByText(COULD_NOT_LOAD)).toHaveLength(1);
    await tapInstallTheApp();
    expect(panel.loads).toBe(3);
    expect(sheet()).toBeInTheDocument();
    expect(message()).toBeNull();
  });

  it('shown by itself it still never tries again (FRONTEND-15)', async () => {
    const { router } = await loadFailsWhileNoCardIsShown();
    await act(() => router.navigate('/login'));
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    await act(() => router.navigate('/book'));
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    expect(panel.loads).toBe(1);
    expect(sheet()).toBeNull();
    expect(message()).toBeNull();
  });

  it('a load that fails while the card is on screen is still caught there, as before', async () => {
    panel.plan = ['hold'];
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    await wait(0);
    await act(async () => {
      panel.settle!('fail');
      await vi.advanceTimersByTimeAsync(0);
    });
    await wait(0);
    expect(sheet()).toBeNull();
    expect(message()).toBeNull();
    expect(getInstallState().cardUnavailable).toBe(true);
    await tapInstallTheApp();
    expect(panel.loads).toBe(2);
    expect(sheet()).toBeInTheDocument();
  });

  it('a load that fails after a tap asked for it shows the message once, not twice', async () => {
    // Asked for on the sign-in page while the code is still loading, then the load fails: the
    // boundary on screen says so; recording the failure must not unmount it first (no message).
    panel.plan = ['hold'];
    renderAt('/login');
    await tapInstallTheApp();
    expect(panel.loads).toBe(1);
    await act(async () => {
      panel.settle!('fail');
      await vi.advanceTimersByTimeAsync(0);
    });
    await wait(0);
    expect(screen.getAllByText(COULD_NOT_LOAD)).toHaveLength(1);
    await tapInstallTheApp();
    expect(panel.loads).toBe(2);
    expect(sheet()).toBeInTheDocument();
    expect(message()).toBeNull();
  });
});
