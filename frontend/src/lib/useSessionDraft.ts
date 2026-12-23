import { useCallback, useEffect, useRef, useState } from 'react';

/** Prefix of every kept draft in sessionStorage (cleared with the tab). */
export const DRAFT_PREFIX = 'au-draft:';

function read<T>(key: string | null): T | null {
  if (!key || typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(DRAFT_PREFIX + key);
    return raw === null ? null : (JSON.parse(raw) as T);
  } catch {
    return null;
  }
}

function write<T>(key: string | null, value: T | null) {
  if (!key || typeof sessionStorage === 'undefined') return;
  try {
    if (value === null) sessionStorage.removeItem(DRAFT_PREFIX + key);
    else sessionStorage.setItem(DRAFT_PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage full or blocked (private mode): the draft just isn't kept.
  }
}

/**
 * An editor's unsaved draft, kept in sessionStorage for this tab so it survives the session
 * ending mid-edit (sign in again and it is back; raters, 22 Dec 2026, SAD-10) or a reload.
 *
 * `key` should name the editor and the signed-in user (`settings:<user id>`), so another person
 * signing in on the same device never gets it; `null` keeps nothing (no user yet). Returns the
 * draft, a setter (`null` clears it: after a save, a discard or leaving on purpose) and whether the
 * draft was found in storage when the page opened.
 */
export function useSessionDraft<T>(key: string | null) {
  const [draft, setDraftState] = useState<T | null>(() => read<T>(key));
  const [restored] = useState(() => read<T>(key) !== null);
  const keyRef = useRef(key);

  // Kept in step with the state, so the latest draft is what a 401 redirect leaves behind.
  useEffect(() => {
    keyRef.current = key;
    write(key, draft);
  }, [key, draft]);

  const setDraft = useCallback((next: T | null | ((current: T | null) => T | null)) => {
    setDraftState((current) =>
      typeof next === 'function' ? (next as (c: T | null) => T | null)(current) : next,
    );
  }, []);

  /** Drop the kept copy now (the state follows on the next render). */
  const clear = useCallback(() => {
    write(keyRef.current, null);
    setDraftState(null);
  }, []);

  return { draft, setDraft, clear, restored };
}
