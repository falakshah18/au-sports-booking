import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DRAFT_PREFIX, useSessionDraft } from './useSessionDraft';

/*
 * The kept draft of an editor (sessionStorage, this tab only). Round 1 of the #354 review
 * (editors-1, -3, -6): every draft was written, even one that changed nothing, so it came back
 * later as "Your unsaved changes are back" over a newer version. A draft is kept, and restored,
 * only while it is worth keeping.
 */
afterEach(() => sessionStorage.clear());

interface Draft {
  text: string;
}
const KEY = 'rules:u-1';
const stored = () => sessionStorage.getItem(DRAFT_PREFIX + KEY);
const differs = (from: string) => (draft: Draft) => draft.text !== from;

describe('useSessionDraft', () => {
  it('keeps a draft in sessionStorage and gives it back on the next mount, marked restored', () => {
    const first = renderHook(() => useSessionDraft<Draft>(KEY));
    expect(first.result.current.restored).toBe(false);
    act(() => first.result.current.setDraft({ text: 'Mine.' }));
    expect(JSON.parse(stored()!)).toEqual({ text: 'Mine.' });
    first.unmount();
    const second = renderHook(() => useSessionDraft<Draft>(KEY));
    expect(second.result.current.draft).toEqual({ text: 'Mine.' });
    expect(second.result.current.restored).toBe(true);
  });

  it('a draft not worth keeping stays in the page but not in sessionStorage', () => {
    const { result } = renderHook(() => useSessionDraft<Draft>(KEY, differs('Saved.')));
    act(() => result.current.setDraft({ text: 'Mine.' }));
    expect(stored()).not.toBeNull();
    act(() => result.current.setDraft({ text: 'Saved.' }));
    expect(result.current.draft).toEqual({ text: 'Saved.' });
    expect(stored()).toBeNull();
  });

  it('a kept draft that is not worth keeping is neither restored nor left behind', () => {
    sessionStorage.setItem(DRAFT_PREFIX + KEY, JSON.stringify({ text: 'Saved.' }));
    const { result } = renderHook(() => useSessionDraft<Draft>(KEY, differs('Saved.')));
    expect(result.current.draft).toBeNull();
    expect(result.current.restored).toBe(false);
    expect(stored()).toBeNull();
  });

  it('is checked again when what it is compared with changes, with no new draft', () => {
    let current = 'Saved.';
    const { result, rerender } = renderHook(() => useSessionDraft<Draft>(KEY, differs(current)));
    act(() => result.current.setDraft({ text: 'Theirs.' }));
    expect(stored()).not.toBeNull();
    // Someone else published exactly this text: nothing is left to keep.
    current = 'Theirs.';
    rerender();
    expect(stored()).toBeNull();
  });

  it('a check that throws on a broken kept value counts as not worth keeping', () => {
    sessionStorage.setItem(DRAFT_PREFIX + KEY, JSON.stringify({ text: 5 }));
    const { result } = renderHook(() =>
      useSessionDraft<Draft>(KEY, (draft) => draft.text.trim() !== ''),
    );
    expect(result.current.draft).toBeNull();
    expect(result.current.restored).toBe(false);
    expect(stored()).toBeNull();
  });

  it('unreadable JSON is no draft', () => {
    sessionStorage.setItem(DRAFT_PREFIX + KEY, '{oops');
    const { result } = renderHook(() => useSessionDraft<Draft>(KEY));
    expect(result.current.draft).toBeNull();
    expect(result.current.restored).toBe(false);
  });

  it('clear() drops the kept copy at once and the state after', () => {
    const { result } = renderHook(() => useSessionDraft<Draft>(KEY));
    act(() => result.current.setDraft({ text: 'Mine.' }));
    act(() => result.current.clear());
    expect(stored()).toBeNull();
    expect(result.current.draft).toBeNull();
  });

  it('keeps nothing without a key (no signed-in user yet)', () => {
    const { result } = renderHook(() => useSessionDraft<Draft>(null));
    act(() => result.current.setDraft({ text: 'Mine.' }));
    expect(sessionStorage.length).toBe(0);
  });
});
