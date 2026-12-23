import { useEffect, useEffectEvent } from 'react';

/** The key our history entries carry, next to React Router's own state. */
const MARK = '__sheet';

let counter = 0;
/** A just-closed sheet's entry waiting to be removed (lets StrictMode's re-run reuse it). */
let pending: { token: string; timer: ReturnType<typeof setTimeout> } | null = null;

function currentToken(): unknown {
  const state: unknown = window.history.state;
  return state && typeof state === 'object' ? (state as Record<string, unknown>)[MARK] : undefined;
}

/**
 * The Back button (Android's, the browser's, a swipe) closes the open sheet instead of leaving the
 * page (raters, 22 Dec 2026: in the installed app Back on the booking sheet closed the whole app).
 *
 * While `active`, one history entry with the same URL is added; Back removes it and calls
 * `onBack`. When the sheet closes another way (Close, Escape, the backdrop, a booking that went
 * through) that entry is taken off again, so Back afterwards behaves as before. If the page has
 * navigated meanwhile (a link inside the sheet) the entry is no longer the current one and is left
 * alone, so the navigation is never undone.
 */
export function useCloseOnBack(active: boolean, onBack: () => void): void {
  const handleBack = useEffectEvent(onBack);

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    let token: string;
    if (pending && currentToken() === pending.token) {
      // StrictMode ran the cleanup and this effect again: keep the entry it was about to remove.
      clearTimeout(pending.timer);
      token = pending.token;
      pending = null;
    } else {
      counter += 1;
      token = `sheet-${counter}`;
      const state: unknown = window.history.state;
      const base = state && typeof state === 'object' ? state : {};
      window.history.pushState({ ...base, [MARK]: token }, '');
    }
    let popped = false;

    function onPopState() {
      if (currentToken() === token) return; // came back to our own entry (Forward)
      popped = true;
      window.removeEventListener('popstate', onPopState);
      handleBack();
    }
    window.addEventListener('popstate', onPopState);

    return () => {
      window.removeEventListener('popstate', onPopState);
      if (popped || currentToken() !== token) return;
      const timer = setTimeout(() => {
        if (pending?.token === token) pending = null;
        // Still on our entry (nothing navigated in the meantime): take it off.
        if (currentToken() === token) window.history.back();
      }, 0);
      pending = { token, timer };
    };
  }, [active]);
}
