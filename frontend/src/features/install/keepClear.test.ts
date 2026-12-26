import { afterEach, describe, expect, it, vi } from 'vitest';
import { boxAtTop, coversKeepClear, KEEP_CLEAR_ATTRIBUTE, wouldCover } from './keepClear';

/*
 * LB-1 (live cross-browser run, 25 Dec 2026): on a phone held sideways the install card that shows
 * by itself sat over "Continue with Google". The rule: shown by itself, the card never covers a
 * page's primary action (marked `data-install-card-keep-clear`), at any scroll position. The card
 * is fixed to the bottom and scrolling only moves the page up, so the action is clear at every
 * scroll position exactly when, with the page scrolled to the top, it ends above the space the card
 * keeps free (its height, its gap to the bottom and a 12px gap above it).
 */

const box = (top: number, bottom: number, left = 157, right = 577) => ({
  top,
  bottom,
  left,
  right,
});
/** The card on an iPhone 15 Pro held sideways (734 x 343): the space it keeps starts at y 225. */
const card = { top: 225, left: 159, right: 575 };

describe('wouldCover: the card at the bottom against one primary action', () => {
  it('an action that ends above the space the card keeps is clear', () => {
    expect(wouldCover(card, box(100, 200))).toBe(false);
    expect(wouldCover(card, box(181, 225))).toBe(false);
  });

  it('an action that reaches into that space is covered (LB-1: Google at y 262-306)', () => {
    expect(wouldCover(card, box(182, 226))).toBe(true);
    expect(wouldCover(card, box(262, 306))).toBe(true);
  });

  it('an action below the bottom of the screen is covered too: scrolled up, it passes under the card', () => {
    expect(wouldCover(card, box(900, 952))).toBe(true);
  });

  it('side by side is clear (from lg the card sits over the photo, the column on the left)', () => {
    expect(wouldCover({ top: 694, left: 896, right: 1256 }, box(700, 752, 72, 472))).toBe(false);
    // Touching edges do not overlap.
    expect(wouldCover({ top: 0, left: 472, right: 832 }, box(10, 60, 72, 472))).toBe(false);
    expect(wouldCover({ top: 0, left: 0, right: 72 }, box(10, 60, 72, 472))).toBe(false);
  });

  it('a card at md, in the bottom corner, still covers a centred column it reaches into', () => {
    // Pixel 7 held sideways (851 x 393): the column at 225-625, the card at 467-827.
    expect(wouldCover({ top: 279 - 12, left: 467, right: 827 }, box(258, 310, 225, 625))).toBe(
      true,
    );
  });
});

describe('boxAtTop: where the action is with the page scrolled to the top', () => {
  afterEach(() => document.body.replaceChildren());

  function nested() {
    const outer = document.createElement('div');
    const inner = document.createElement('div');
    const action = document.createElement('div');
    inner.append(action);
    outer.append(inner);
    document.body.append(outer);
    return { outer, inner, action };
  }

  it('adds back how far every box around it is scrolled (the sign-in page scrolls a full-height box)', () => {
    const { outer, inner, action } = nested();
    vi.spyOn(action, 'getBoundingClientRect').mockReturnValue(new DOMRect(157, 182, 420, 44));
    Object.defineProperty(outer, 'scrollTop', { configurable: true, value: 50 });
    Object.defineProperty(inner, 'scrollTop', { configurable: true, value: 26 });
    expect(boxAtTop(action)).toEqual({ top: 258, bottom: 302, left: 157, right: 577 });
  });

  it('adds back the window scroll as well (document.documentElement)', () => {
    const { action } = nested();
    vi.spyOn(action, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 10, 100, 40));
    Object.defineProperty(document.documentElement, 'scrollTop', {
      configurable: true,
      value: 30,
    });
    try {
      expect(boxAtTop(action)).toEqual({ top: 40, bottom: 80, left: 0, right: 100 });
    } finally {
      Reflect.deleteProperty(document.documentElement, 'scrollTop');
    }
  });

  it('an action that is not drawn (display: none, zero size) has no box', () => {
    const { action } = nested();
    expect(boxAtTop(action)).toBeNull();
    vi.spyOn(action, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 0, 44));
    expect(boxAtTop(action)).toBeNull();
  });
});

describe('coversKeepClear: the card against every marked action on the page', () => {
  afterEach(() => document.body.replaceChildren());

  function marked(rect: DOMRect) {
    const action = document.createElement('div');
    action.setAttribute(KEEP_CLEAR_ATTRIBUTE, '');
    vi.spyOn(action, 'getBoundingClientRect').mockReturnValue(rect);
    document.body.append(action);
    return action;
  }

  function cardAt(left: number, width: number) {
    const element = document.createElement('div');
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, 237, width, 94));
    document.body.append(element);
    return element;
  }

  it('is false on a page with nothing marked', () => {
    expect(coversKeepClear(cardAt(159, 416), 225)).toBe(false);
  });

  it('is true when any marked action reaches into the space the card keeps', () => {
    marked(new DOMRect(157, 40, 420, 44));
    expect(coversKeepClear(cardAt(159, 416), 225)).toBe(false);
    marked(new DOMRect(157, 262, 420, 44));
    expect(coversKeepClear(cardAt(159, 416), 225)).toBe(true);
  });

  it('ignores a marked action that is not drawn', () => {
    marked(new DOMRect(0, 0, 0, 0));
    expect(coversKeepClear(cardAt(159, 416), 225)).toBe(false);
  });

  it('a card that is not drawn (no width) covers nothing', () => {
    marked(new DOMRect(157, 262, 420, 44));
    expect(coversKeepClear(cardAt(0, 0), 225)).toBe(false);
  });
});
