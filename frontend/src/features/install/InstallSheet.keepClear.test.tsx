import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONES, stubDevice } from '@/test/device';
import {
  fireInstallEvent,
  installCardSpace,
  installSheet as sheet,
  passTime as wait,
  renderInstallSheetAt as renderAt,
} from '@/test/install';
import { SHOWN_THIS_SESSION_KEY } from './installMemory';
import { requestInstallSheet } from './installPrompt';
import { INSTALL_SHEET_DELAY_MS } from './InstallSheet';
// Loaded up front, so the lazy panel renders as soon as it is due (no real I/O under fake timers).
import './InstallSheetPanel';

/*
 * LB-1 (live cross-browser run, 25 Dec 2026): on an iPhone 15 Pro held sideways (734 x 343) the
 * card that shows by itself after about 4 s sat over "Continue with Google": a tap at the button
 * landed on the card, and the reader had to close it or scroll 76 px. The rule: shown by itself,
 * the card never covers the page's primary action, at any size or scroll position. Where it would,
 * it does not show by itself (a phone on its side, very large text); "Install the app" still opens
 * it, because the reader asked. jsdom has no layout, so the boxes are set by hand: the numbers are
 * the ones measured on the live site.
 */

interface Layout {
  viewportHeight: number;
  /** The card's height and sides (it sits 0px above the bottom here: jsdom computes no `bottom`). */
  card: { height: number; left: number; right: number };
  /** The primary action with the page scrolled to the top. */
  action: { top: number; bottom: number; left: number; right: number };
}

const SIDEWAYS: Layout = {
  viewportHeight: 343,
  card: { height: 94, left: 159, right: 575 },
  action: { top: 258, bottom: 310, left: 157, right: 577 },
};
const UPRIGHT: Layout = {
  viewportHeight: 844,
  card: { height: 94, left: 12, right: 378 },
  action: { top: 517, bottom: 569, left: 20, right: 370 },
};
/** 200% text on a 390 x 844 phone: the card is 366px tall, the button low on the screen. */
const LARGE_TEXT: Layout = {
  viewportHeight: 844,
  card: { height: 366, left: 12, right: 378 },
  action: { top: 759, bottom: 863, left: 20, right: 370 },
};
/** A desktop: the card in the bottom corner over the photo, the sign-in column on the left. */
const SIDE_BY_SIDE: Layout = {
  viewportHeight: 800,
  card: { height: 90, left: 896, right: 1256 },
  action: { top: 700, bottom: 752, left: 72, right: 472 },
};

/** The mark a page puts on its primary action (the sign-in page: Google's button). */
const KEEP_CLEAR_ATTRIBUTE = 'data-install-card-keep-clear';

let layout: Layout = UPRIGHT;
let scroller: HTMLElement;
let action: HTMLElement;
let scrolledBy = 0;
const realInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');

/** A stand-in for the sign-in page's scroll box and the slot that holds Google's button. */
function signInAction() {
  scroller = document.createElement('div');
  action = document.createElement('div');
  action.setAttribute(KEEP_CLEAR_ATTRIBUTE, '');
  scroller.append(action);
  document.body.append(scroller);
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => scrolledBy });
}

function setLayout(next: Layout) {
  layout = next;
}

/** Turning the phone: the new boxes, then the resize event the browser sends. */
function turnTo(next: Layout) {
  setLayout(next);
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-22T10:00:00+05:30') });
  setLayout(UPRIGHT);
  scrolledBy = 0;
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    get: () => layout.viewportHeight,
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute('data-install-card') ? layout.card.height : 0;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.hasAttribute('data-install-card')) {
      const { height, left, right } = layout.card;
      return new DOMRect(left, layout.viewportHeight - height, right - left, height);
    }
    if (this.hasAttribute(KEEP_CLEAR_ATTRIBUTE)) {
      const { top, bottom, left, right } = layout.action;
      return new DOMRect(left, top - scrolledBy, right - left, bottom - top);
    }
    return new DOMRect();
  });
  signInAction();
});

afterEach(() => {
  scroller.remove();
  if (realInnerHeight) Object.defineProperty(window, 'innerHeight', realInnerHeight);
  vi.useRealTimers();
});

describe('shown by itself, the card never covers the sign-in button (LB-1)', () => {
  beforeEach(() => stubDevice(PHONES.iphone));

  it('upright: it fits below the button, so it shows and keeps its space', async () => {
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    expect(installCardSpace()).toBe(`${94 + 12}px`);
  });

  it('a phone on its side: it does not show by itself, and keeps no space', async () => {
    setLayout(SIDEWAYS);
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).not.toBeInTheDocument();
    expect(installCardSpace()).toBe('');
    // Nor later on that visit.
    await wait(INSTALL_SHEET_DELAY_MS * 3);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('200% text: the button is low and the card tall, so it does not show by itself', async () => {
    setLayout(LARGE_TEXT);
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('a button below the bottom of the screen counts too: scrolling it up would pass it under the card', async () => {
    setLayout({ ...LARGE_TEXT, action: { ...LARGE_TEXT.action, top: 900, bottom: 1004 } });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('scrolled down before it is due: judged as the page opens, so it still stays away', async () => {
    setLayout(SIDEWAYS);
    // Scrolled 76px, the button would sit clear above the card (y 182-234)... until scrolled back.
    scrolledBy = 76;
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('side by side (desktop): the card sits beside the column, so it shows', async () => {
    setLayout(SIDE_BY_SIDE);
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('a button that is not drawn (display: none) does not keep it away', async () => {
    setLayout({ ...SIDEWAYS, action: { top: 0, bottom: 0, left: 0, right: 0 } });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('a page with nothing to keep clear shows it as before, even on a short screen', async () => {
    setLayout(SIDEWAYS);
    action.removeAttribute(KEEP_CLEAR_ATTRIBUTE);
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('turning the phone while it shows: it steps aside, frees the space and stays away this visit', async () => {
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    turnTo(SIDEWAYS);
    await wait(0);
    expect(sheet()).not.toBeInTheDocument();
    expect(installCardSpace()).toBe('');
    // Turned back: still away for this visit to the page (no card popping in and out).
    turnTo(UPRIGHT);
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('text made larger while it shows (the card grows over the button): it steps aside', async () => {
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    // The card's own size changed: no resize event, only the ResizeObserver (none in jsdom), so
    // the window event stands in for it here; the Playwright spec covers the real observer.
    turnTo(LARGE_TEXT);
    await wait(0);
    expect(sheet()).not.toBeInTheDocument();
  });
});

describe('"Install the app" still opens it on a short screen (the reader asked)', () => {
  beforeEach(() => stubDevice(PHONES.iphone));

  it('opens over the button when asked for, takes focus, and the close X closes it', async () => {
    setLayout(SIDEWAYS);
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).not.toBeInTheDocument();
    act(() => requestInstallSheet());
    await wait(0);
    const card = sheet()!;
    expect(card).toBeInTheDocument();
    expect(card).toHaveFocus();
    expect(installCardSpace()).toBe(`${94 + 12}px`);
    fireEvent.click(within(card).getByRole('button', { name: 'Close' }));
    expect(sheet()).not.toBeInTheDocument();
    expect(installCardSpace()).toBe('');
  });

  it('asked for, it stays when the phone turns', async () => {
    renderAt('/login');
    act(() => requestInstallSheet());
    await wait(0);
    expect(sheet()).toBeInTheDocument();
    turnTo(SIDEWAYS);
    await wait(0);
    expect(sheet()).toBeInTheDocument();
    turnTo(UPRIGHT);
    turnTo(SIDEWAYS);
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
  });

  it('already up by itself, then asked for: it no longer steps aside when the phone turns', async () => {
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    act(() => requestInstallSheet());
    await wait(0);
    turnTo(SIDEWAYS);
    await wait(0);
    expect(sheet()).toBeInTheDocument();
  });

  it('Escape closes the card it opened', async () => {
    setLayout(SIDEWAYS);
    renderAt('/login');
    act(() => requestInstallSheet());
    await wait(0);
    expect(sheet()).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(sheet()).not.toBeInTheDocument();
  });
});

describe('the other rules still hold', () => {
  it("Android, a phone on its side: no card by itself (Chrome's own dialog stays one tap away)", async () => {
    stubDevice(PHONES.android);
    setLayout(SIDEWAYS);
    renderAt('/login');
    fireInstallEvent();
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('the installed app never shows it, whatever the screen', async () => {
    stubDevice({ ...PHONES.iphone, displayMode: 'standalone' });
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS * 2);
    expect(sheet()).not.toBeInTheDocument();
  });

  it("home page: a card that never really showed does not use up the session's one ask", async () => {
    stubDevice(PHONES.iphone);
    setLayout(SIDEWAYS);
    renderAt('/book');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).not.toBeInTheDocument();
    expect(sessionStorage.getItem(SHOWN_THIS_SESSION_KEY)).toBeNull();
  });

  it('home page: a card that did show uses it up, as before', async () => {
    stubDevice(PHONES.iphone);
    renderAt('/book');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    expect(sessionStorage.getItem(SHOWN_THIS_SESSION_KEY)).toBe('1');
  });
});

/*
 * Verification of a371e5f2 (25 Dec 2026), FRONTEND-0: the sign-in button's slot can turn up after
 * the card is already up (an expired session with the session hint still set: the sign-in page
 * waits for a slow GET /me behind a spinner while the card's 4 s run out). The card must notice it
 * then, not only the marks that were there when it appeared.
 */
describe('a button that turns up after the card (FRONTEND-0)', () => {
  beforeEach(() => stubDevice(PHONES.iphone));

  it('the slot is added under the card: it steps aside and frees the space', async () => {
    setLayout(SIDEWAYS);
    scroller.remove();
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    // Nothing to keep clear yet (the spinner): it shows.
    expect(sheet()).toBeInTheDocument();
    act(() => {
      document.body.append(scroller);
    });
    await wait(0);
    expect(sheet()).not.toBeInTheDocument();
    expect(installCardSpace()).toBe('');
  });

  it('an element already on the page is marked later: it steps aside too', async () => {
    setLayout(SIDEWAYS);
    action.removeAttribute(KEEP_CLEAR_ATTRIBUTE);
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    act(() => action.setAttribute(KEEP_CLEAR_ATTRIBUTE, ''));
    await wait(0);
    expect(sheet()).not.toBeInTheDocument();
  });

  it('a slot that turns up clear of the card (side by side) leaves it up', async () => {
    setLayout(SIDE_BY_SIDE);
    scroller.remove();
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    act(() => {
      document.body.append(scroller);
    });
    await wait(0);
    expect(sheet()).toBeInTheDocument();
  });

  it('asked for ("Install the app"), it stays when the slot turns up under it', async () => {
    setLayout(SIDEWAYS);
    scroller.remove();
    renderAt('/login');
    act(() => requestInstallSheet());
    await wait(0);
    act(() => {
      document.body.append(scroller);
    });
    await wait(0);
    expect(sheet()).toBeInTheDocument();
  });

  it('stops watching the page once the card is gone', async () => {
    // Every MutationObserver that watches for the mark, and whether it was let go.
    const watchers: { disconnected: boolean }[] = [];
    const Real = globalThis.MutationObserver;
    globalThis.MutationObserver = class extends Real {
      entry = { disconnected: false };
      override observe(target: Node, options?: MutationObserverInit) {
        if (options?.attributeFilter?.includes(KEEP_CLEAR_ATTRIBUTE)) watchers.push(this.entry);
        super.observe(target, options);
      }
      override disconnect() {
        this.entry.disconnected = true;
        super.disconnect();
      }
    };
    try {
      renderAt('/login');
      await wait(INSTALL_SHEET_DELAY_MS);
      expect(sheet()).toBeInTheDocument();
      expect(watchers).toHaveLength(1);
      expect(watchers[0].disconnected).toBe(false);
      fireEvent.click(within(sheet()!).getByRole('button', { name: 'Close' }));
      expect(sheet()).not.toBeInTheDocument();
      expect(watchers[0].disconnected).toBe(true);
    } finally {
      globalThis.MutationObserver = Real;
    }
  });
});

/*
 * FRONTEND-2: where the card would cover the button after a turn or larger text, it is gone in the
 * same task as the resize event or the ResizeObserver callback, which the browser runs before it
 * paints the frame. A normal React update would come in a later task, after a frame painted with
 * the card over the button. Checked inside the event: nothing else gets to run in between.
 */
describe('stepping aside before the browser paints (FRONTEND-2)', () => {
  beforeEach(() => stubDevice(PHONES.iphone));

  it('turning the phone: gone before the resize event returns', async () => {
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    setLayout(SIDEWAYS);
    let shownAfterResize: boolean | undefined;
    act(() => {
      window.dispatchEvent(new Event('resize'));
      shownAfterResize = sheet() !== null;
    });
    expect(shownAfterResize).toBe(false);
  });

  it('larger text (a ResizeObserver entry): gone before the callback returns', async () => {
    const callbacks: ResizeObserverCallback[] = [];
    const real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    try {
      renderAt('/login');
      await wait(INSTALL_SHEET_DELAY_MS);
      expect(sheet()).toBeInTheDocument();
      expect(callbacks.length).toBeGreaterThan(0);
      setLayout(LARGE_TEXT);
      let shownAfterCallback: boolean | undefined;
      act(() => {
        for (const callback of callbacks) callback([], {} as ResizeObserver);
        shownAfterCallback = sheet() !== null;
      });
      expect(shownAfterCallback).toBe(false);
    } finally {
      globalThis.ResizeObserver = real;
    }
  });

  it('a slot that turns up under it: gone before the page can paint (a microtask)', async () => {
    setLayout(SIDEWAYS);
    scroller.remove();
    renderAt('/login');
    await wait(INSTALL_SHEET_DELAY_MS);
    expect(sheet()).toBeInTheDocument();
    document.body.append(scroller);
    // MutationObserver callbacks run as microtasks, before the next task and before any paint.
    await Promise.resolve();
    await Promise.resolve();
    expect(sheet()).not.toBeInTheDocument();
  });
});
