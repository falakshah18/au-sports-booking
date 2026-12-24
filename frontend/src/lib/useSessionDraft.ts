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

/** The check, safe on a broken kept value (a check that throws keeps nothing). */
function worth<T>(worthKeeping: (draft: T) => boolean, draft: T | null): boolean {
  if (draft === null) return false;
  try {
    return worthKeeping(draft);
  } catch {
    return false;
  }
}

const always = () => true;

/**
 * An editor's unsaved draft, kept in sessionStorage for this tab so it survives the session
 * ending mid-edit (sign in again and it is back; raters, 22 Dec 2026, SAD-10) or a reload.
 *
 * `key` should name the editor and the signed-in user (`settings:<user id>`), so another person
 * signing in on the same device never gets it; `null` keeps nothing (no user yet). Returns the
 * draft, a setter (`null` clears it: after a save, a discard or leaving on purpose) and whether the
 * draft was found in storage when the page opened.
 *
 * `worthKeeping` says whether a draft changes anything; it is checked on every render, so it may
 * compare with what the server has now. A draft that changes nothing (a letter typed and deleted,
 * a rule set back to its saved value) stays in the page, so typing goes on as before, but is not
 * kept, and one found in storage is neither restored nor left there. Such a draft used to come
 * back on the next visit as "Your unsaved changes are back" over a colleague's newer version
 * (review of #354, 24 Dec 2026). The check also gets whatever is in storage: it must not trust its
 * shape (one that throws counts as not worth keeping).
 */
export function useSessionDraft<T>(
  key: string | null,
  worthKeeping: (draft: T) => boolean = always,
) {
  const [first] = useState(() => {
    const kept = read<T>(key);
    return worth(worthKeeping, kept) ? kept : null;
  });
  const [draft, setDraftState] = useState<T | null>(first);
  const restored = first !== null;
  const keyRef = useRef(key);
  const keep = worth(worthKeeping, draft);

  // Kept in step with the state, so the latest draft is what a 401 redirect leaves behind.
  useEffect(() => {
    keyRef.current = key;
    write(key, keep ? draft : null);
  }, [key, draft, keep]);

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
