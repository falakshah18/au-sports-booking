import { useEffect, useEffectEvent, useState } from 'react';

/** The key our history entries carry, next to React Router's own state. */
const MARK = '__sheet';

/**
 * Names entries of this page load only. history.state (and so the mark) survives a reload while
 * this module starts again, so a counter alone named the first sheet after a reload like an entry
 * the last load left in history, and its first Back did nothing (review of #354).
 */
const LOAD = Math.random().toString(36).slice(2, 10);
let counter = 0;

/** Entries this page load added that are still in history, oldest (lowest) first. */
const live: string[] = [];
/**
 * Entries whose sheet closed another way just now, waiting to be taken off. A sheet that mounts
 * in the same commit on the current one takes it over instead (StrictMode's second run of the
 * effect, "You're in!" after the confirm sheet).
 */
const closing = new Set<string>();
let closingTimer: ReturnType<typeof setTimeout> | null = null;

function currentToken(): unknown {
  const state: unknown = window.history.state;
  return state && typeof state === 'object' ? (state as Record<string, unknown>)[MARK] : undefined;
}

function newToken(): string {
  counter += 1;
  return `${LOAD}:${counter}`;
}

/** The number in one of this load's tokens (later entries have larger ones); else null. */
function order(token: unknown): number | null {
  if (typeof token !== 'string' || !token.startsWith(`${LOAD}:`)) return null;
  return Number(token.slice(LOAD.length + 1));
}

function forget(token: string) {
  const index = live.indexOf(token);
  if (index !== -1) live.splice(index, 1);
}

/**
 * Take the closed entries off: the current one and each closed one right under it, in one step
 * (Undo in the toast while the Invite sheet is open on "You're in!" closes both at once). An
 * entry that is no longer current (a link navigated meanwhile) is left alone, so a navigation is
 * never undone.
 */
function takeOffClosed() {
  closingTimer = null;
  let steps = 0;
  let index = live.indexOf(String(currentToken()));
  while (index >= 0 && closing.has(live[index])) {
    steps += 1;
    index -= 1;
  }
  for (const token of closing) forget(token);
  closing.clear();
  if (steps === 1) window.history.back();
  else if (steps > 1) window.history.go(-steps);
}

/** Is the current history entry one a sheet added (this page load's or a reloaded one)? */
export function isSheetEntry(): boolean {
  return typeof window !== 'undefined' && currentToken() !== undefined;
}

/**
 * The Back button (Android's, the browser's, a swipe) closes the open sheet instead of leaving the
 * page (raters, 22 Dec 2026: in the installed app Back on the booking sheet closed the whole app).
 *
 * While `active`, one history entry with the same URL is added; Back removes it and calls
 * `onBack`. If the sheet stays open (it refused: a booking being sent), the entry is added again,
 * so the next Back still closes it instead of leaving the page. When the sheet closes another way
 * (Close, Escape, the backdrop, a booking that went through) that entry is taken off again, so
 * Back afterwards behaves as before. If the page has navigated meanwhile (a link inside the sheet)
 * the entry is no longer the current one and is left alone, so the navigation is never undone.
 * Forward onto the entry of a sheet opened later (and closed by Back) is not a Back.
 */
export function useCloseOnBack(active: boolean, onBack: () => void): void {
  const handleBack = useEffectEvent(onBack);
  // Bumped by a Back: if the sheet is still open after it, the effect runs again and re-adds
  // the entry (on unmount the effect is simply gone).
  const [backs, setBacks] = useState(0);

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    let token: string;
    const current = currentToken();
    if (typeof current === 'string' && closing.has(current)) {
      // A sheet closed in this commit (or StrictMode ran the cleanup): keep its entry.
      closing.delete(current);
      token = current;
    } else {
      token = newToken();
      const state: unknown = window.history.state;
      const base = state && typeof state === 'object' ? state : {};
      window.history.pushState({ ...base, [MARK]: token }, '');
      live.push(token);
    }
    let popped = false;

    function onPopState() {
      const now = currentToken();
      if (now === token) return; // came back to our own entry (Forward)
      const ours = order(token);
      const theirs = order(now);
      // Forward onto the entry of a sheet opened after ours (and since closed): not a Back.
      if (ours !== null && theirs !== null && theirs > ours) return;
      popped = true;
      forget(token);
      window.removeEventListener('popstate', onPopState);
      handleBack();
      setBacks((count) => count + 1);
    }
    window.addEventListener('popstate', onPopState);

    return () => {
      window.removeEventListener('popstate', onPopState);
      if (popped) return;
      closing.add(token);
      closingTimer ??= setTimeout(takeOffClosed, 0);
    };
  }, [active, backs]);
}
