import { useEffect } from 'react';

/**
 * The space the toasts ask the page to keep free at its bottom while one shows, on <html>, the way
 * the install card asks with `--install-card-space`: the sign-in page and the onboarding, student
 * and staff layouts pad their ends by it, so every link can be scrolled clear of a toast (F-10,
 * 25 Dec 2026: "A new version of the app is ready / Reload", which stays until it is answered,
 * sat over the sign-in footer's Privacy link on a desktop).
 */
export const TOAST_SPACE = '--toast-space';
/** The gap kept between the page's last line and the top of the highest toast. */
const GAP_ABOVE_PX = 12;

/**
 * The toasts' stack at the bottom of the screen (ToastProvider): the box that holds its two live
 * regions (assertive for errors, polite for the rest), outside any sheet (a sheet holds its toasts
 * itself, above its buttons). Null if the page has none.
 */
export function findToastStack(doc: Document = document): HTMLElement | null {
  for (const errors of Array.from(doc.querySelectorAll<HTMLElement>('[aria-live="assertive"]'))) {
    const stack = errors.parentElement;
    if (
      stack &&
      stack !== doc.body &&
      stack.querySelector(':scope > [aria-live="polite"]') &&
      !stack.closest('[role="dialog"], [role="alertdialog"]')
    ) {
      return stack;
    }
  }
  return null;
}

/**
 * The room the page keeps under a stack `stackHeight` px tall: from the top of the highest toast to
 * the bottom of the screen and 12px more, or null while no toast shows (the empty stack has no
 * height). Only the height is measured: the stack's lift from the bottom of the screen is CSS,
 * `--toast-lift` (index.css, the same as ToastProvider's `bottom`), which follows `--toast-offset`.
 * So when bottom tabs or a decision bar mount or go and the stack moves without changing size,
 * the room moves with it and nothing has to measure again (QA 25 Dec 2026, round 2: signed in
 * from /login with a toast up, Book a court kept 64 px too little).
 */
export function toastSpaceFor(stackHeight: number): string | null {
  if (stackHeight < 1) return null;
  return `calc(${Math.ceil(stackHeight)}px + var(--toast-lift) + ${GAP_ABOVE_PX}px)`;
}

/**
 * Keeps `--toast-space` on <html> up to date while toasts come and go, wrap (larger text) or the
 * window changes size; layout boxes only, so a toast's slide-in does not change it. Mounted once,
 * by RootLayout, inside the ToastProvider.
 */
export function useToastSpace() {
  useEffect(() => {
    const stack = findToastStack();
    if (!stack) return;
    const root = document.documentElement;
    const measure = () => {
      const space = toastSpaceFor(stack.getBoundingClientRect().height);
      if (space) root.style.setProperty(TOAST_SPACE, space);
      else root.style.removeProperty(TOAST_SPACE);
    };
    measure();
    const resizes = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    resizes?.observe(stack);
    // A toast added or removed (also where ResizeObserver is missing).
    const changes = typeof MutationObserver === 'function' ? new MutationObserver(measure) : null;
    changes?.observe(stack, { childList: true, subtree: true });
    window.addEventListener('resize', measure);
    return () => {
      resizes?.disconnect();
      changes?.disconnect();
      window.removeEventListener('resize', measure);
      root.style.removeProperty(TOAST_SPACE);
    };
  }, []);
}
