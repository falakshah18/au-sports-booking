/**
 * The install card never covers a page's primary action (LB-1, live cross-browser run, 25 Dec
 * 2026: on a phone held sideways it sat over "Continue with Google"). A page marks that action
 * with this attribute (the sign-in page: the slot that holds Google's button); shown by itself, the
 * card only appears where it can sit below it.
 *
 * Why this rule and not a fixed screen height: the card's height depends on the text size and the
 * language (90px at normal text, 366px at 200% text on a phone), and the button's place depends on
 * the screen's width and the text; the space between them is the only thing that says whether the
 * card fits. Measured, not guessed, it holds at every size, including ones no one tested.
 */
export const KEEP_CLEAR_ATTRIBUTE = 'data-install-card-keep-clear';

export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Where an element is with the page scrolled to the top (every scrolling box around it, and the
 * window, back at 0): the page as it opens. Null if it is not drawn (display: none, zero size).
 */
export function boxAtTop(element: Element): Box | null {
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  let scrolled = 0;
  // Boxes that do not scroll have scrollTop 0; <html> holds the window's scroll.
  for (let box = element.parentElement; box; box = box.parentElement) scrolled += box.scrollTop;
  return {
    top: rect.top + scrolled,
    bottom: rect.bottom + scrolled,
    left: rect.left,
    right: rect.right,
  };
}

/**
 * Would a card fixed to the bottom of the screen, keeping the space from `card.top` down free
 * (its height, its gap to the bottom edge and a 12px gap above it), ever cover the action?
 * Scrolling only moves the page up, so the action is clear at every scroll position exactly when,
 * with the page at the top, it ends above that space. An action further down (below the bottom of
 * the screen, at 200% text) counts as covered: scrolled into view, it would pass under the card.
 * Side by side (the card in a corner beside the column) is always clear.
 */
export function wouldCover(card: { top: number; left: number; right: number }, action: Box) {
  const sideBySide = action.right <= card.left || action.left >= card.right;
  return !sideBySide && action.bottom > card.top;
}

/**
 * Does the card, keeping the space from `clearAbove` (a distance from the top of the screen) down
 * free, cover any action the page has marked? Actions that are not drawn are ignored, and so is a
 * card that is not drawn.
 */
export function coversKeepClear(card: Element, clearAbove: number): boolean {
  const { left, right, width } = card.getBoundingClientRect();
  if (width === 0) return false;
  return Array.from(document.querySelectorAll(`[${KEEP_CLEAR_ATTRIBUTE}]`)).some((action) => {
    const box = boxAtTop(action);
    return box !== null && wouldCover({ top: clearAbove, left, right }, box);
  });
}
