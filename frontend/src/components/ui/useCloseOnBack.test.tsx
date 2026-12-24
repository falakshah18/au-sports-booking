import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSheetEntry, sheetEntryGoingOff, useCloseOnBack } from './useCloseOnBack';

/*
 * The Back button closes the open sheet instead of leaving the page (raters, 22 Dec 2026), with
 * jsdom's real history: pushState, back(), go() and popstate.
 *
 * Review of #354:
 * - shared-2 / student-3: Back while the sheet refuses to close (a booking or cancel being sent)
 *   used up its history entry, so the next Back left the page (or closed the installed app).
 * - student-4: the entries were named sheet-1, sheet-2… afresh on every page load, while
 *   history.state survives a reload, so the first Back after a reload could find "its own" entry
 *   and do nothing.
 * - student-2: two entries closed at once ("You're in!" with the Invite sheet open, Undo) took
 *   only the top one off, so a later Back went /book → /book and nothing seemed to happen.
 */

type State = Record<string, unknown> | null;
const state = () => window.history.state as State;
const mark = () => state()?.__sheet;
const page = () => state()?.page;

/** Move through history and wait until the browser has (popstate). */
async function traverse(move: () => void) {
  await act(async () => {
    const moved = new Promise((resolve) =>
      window.addEventListener('popstate', resolve, { once: true }),
    );
    move();
    await moved;
  });
}
const back = () => traverse(() => window.history.back());
const forward = () => traverse(() => window.history.forward());

/** Let the hook's scheduled clean-up (a 0 ms timer, then history.back) run. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

/** A sheet panel: mounted = open. */
function Panel({ onBack, label = 'Sheet' }: { onBack: () => void; label?: string }) {
  useCloseOnBack(true, onBack);
  return <div role="dialog" aria-label={label} />;
}

beforeEach(() => {
  // The page below the one under test, then the page itself (e.g. /book).
  window.history.replaceState({ page: 'before' }, '');
  window.history.pushState({ page: 'book' }, '');
});

afterEach(async () => {
  // A sheet left open at the end is unmounted by RTL: let its entry come off before the next test.
  await settle();
});

describe('useCloseOnBack', () => {
  it('opening adds one entry on the same page; Back calls onBack and stays on the page', async () => {
    const before = window.history.length;
    const onBack = vi.fn();
    function Page() {
      const [open, setOpen] = useState(true);
      return open ? (
        <Panel
          onBack={() => {
            onBack();
            setOpen(false);
          }}
        />
      ) : (
        <p>Board</p>
      );
    }
    render(<Page />);
    expect(window.history.length).toBe(before + 1);
    expect(mark()).toBeDefined();
    expect(page()).toBe('book');
    expect(isSheetEntry()).toBe(true);
    await back();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(page()).toBe('book');
    expect(mark()).toBeUndefined();
    await settle();
    expect(page()).toBe('book');
  });

  it('in StrictMode (effects run twice) it still adds exactly one entry', async () => {
    const before = window.history.length;
    const onBack = vi.fn();
    render(
      <StrictMode>
        <Panel onBack={onBack} />
      </StrictMode>,
    );
    await settle();
    expect(window.history.length).toBe(before + 1);
    expect(mark()).toBeDefined();
    await back();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(page()).toBe('book');
  });

  it('closing another way takes the entry off again, so one Back leaves the page', async () => {
    function Page() {
      const [open, setOpen] = useState(true);
      return open ? (
        <>
          <Panel onBack={() => setOpen(false)} />
          <button type="button" onClick={() => setOpen(false)}>
            Close
          </button>
        </>
      ) : (
        <p>Board</p>
      );
    }
    render(<Page />);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await vi.waitFor(() => expect(mark()).toBeUndefined());
    expect(page()).toBe('book');
    await back();
    expect(page()).toBe('before');
  });

  it('a sheet that opens as another closes takes over its entry (no extra Back)', async () => {
    function Page() {
      const [which, setWhich] = useState<'confirm' | 'success'>('confirm');
      return which === 'confirm' ? (
        <>
          <Panel label="Confirm" onBack={() => {}} />
          <button type="button" onClick={() => setWhich('success')}>
            Book
          </button>
        </>
      ) : (
        <Panel label="Success" onBack={() => {}} />
      );
    }
    const before = window.history.length;
    render(<Page />);
    const token = mark();
    await userEvent.click(screen.getByRole('button', { name: 'Book' }));
    await settle();
    expect(screen.getByRole('dialog', { name: 'Success' })).toBeInTheDocument();
    expect(mark()).toBe(token);
    expect(window.history.length).toBe(before + 1);
  });

  it('a link that navigates from the sheet is never undone: the entry is left alone', async () => {
    const back = vi.spyOn(window.history, 'back');
    const { unmount } = render(<Panel onBack={() => {}} />);
    // The router pushes the next page, then the sheet unmounts with it.
    window.history.pushState({ page: 'my-bookings' }, '');
    unmount();
    await settle();
    expect(back).not.toHaveBeenCalled();
    expect(page()).toBe('my-bookings');
    back.mockRestore();
  });

  /*
   * shared-2 / student-3: Back while a booking is being sent. The sheet stays open (closing would
   * drop the request), and it must keep an entry of its own, so the next Back still closes it.
   */
  it('Back while the sheet refuses to close keeps an entry, so the next Back still closes it', async () => {
    const busy = { current: true };
    const onBack = vi.fn();
    function Page() {
      const [open, setOpen] = useState(true);
      return open ? (
        <Panel
          onBack={() => {
            onBack();
            if (!busy.current) setOpen(false);
          }}
        />
      ) : (
        <p>Board</p>
      );
    }
    render(<Page />);
    await back();
    // Refused: still open, and on an entry of its own again (same page).
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(mark()).toBeDefined();
    expect(page()).toBe('book');

    // The request failed; the sheet shows the error. Back now closes it and stays on the page.
    busy.current = false;
    await back();
    expect(onBack).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(page()).toBe('book');
    await settle();
    expect(page()).toBe('book');
  });

  it('several refused Backs in a row each keep the entry', async () => {
    const busy = { current: true };
    function Page() {
      const [open, setOpen] = useState(true);
      return open ? <Panel onBack={() => !busy.current && setOpen(false)} /> : <p>Board</p>;
    }
    render(<Page />);
    await back();
    await back();
    await back();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(mark()).toBeDefined();
    expect(page()).toBe('book');
    busy.current = false;
    await back();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(page()).toBe('book');
    await back();
    expect(page()).toBe('before');
  });

  /*
   * student-4: history.state, and the mark in it, survives a reload; the page's scripts start
   * afresh. Simulated with a fresh copy of the module for each "page load".
   */
  it('after a reload, an entry left from the last page load is not mistaken for the new sheet’s', async () => {
    // The last load's entry, as a reload on it ("You're in!" was showing) finds it: React Router
    // keeps the state. (Its token is the last load's own: `<load>:<n>`.)
    const stale = 'lastload:1';
    window.history.pushState({ page: 'book', __sheet: stale }, '');

    vi.resetModules();
    const thisLoad = await act(() => import('./useCloseOnBack'));
    // It steps back off the old entry first (student-r2-6, below).
    await waitFor(() => expect(mark()).toBeUndefined());
    const onBack = vi.fn();
    renderHook(() => thisLoad.useCloseOnBack(true, onBack));
    const fresh = mark();
    await back();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(fresh).not.toBe(stale);
  });

  /*
   * student-2: Undo in the toast while the Invite sheet is open on "You're in!" closes both at
   * once. Both entries must come off, so the next Back leaves the page.
   */
  it('two entries closing at once ("You’re in!" and the Invite sheet over it) both come off', async () => {
    function Success({ onUndo }: { onUndo: () => void }) {
      useCloseOnBack(true, () => {});
      const [invite, setInvite] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setInvite(true)}>
            Invite friends
          </button>
          {invite && (
            <>
              <Panel label="Invite" onBack={() => setInvite(false)} />
              <button type="button" onClick={onUndo}>
                Undo
              </button>
            </>
          )}
        </>
      );
    }
    function Page() {
      const [success, setSuccess] = useState(true);
      return success ? <Success onUndo={() => setSuccess(false)} /> : <p>Board</p>;
    }
    render(<Page />);
    await userEvent.click(screen.getByRole('button', { name: 'Invite friends' }));
    expect(screen.getByRole('dialog', { name: 'Invite' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText('Board')).toBeInTheDocument();
    await vi.waitFor(() => expect(mark()).toBeUndefined());
    expect(page()).toBe('book');
    await back();
    expect(page()).toBe('before');
  });

  it('Back with the Invite sheet over "You’re in!" closes only the Invite sheet', async () => {
    const onDone = vi.fn();
    function Success() {
      useCloseOnBack(true, onDone);
      const [invite, setInvite] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setInvite(true)}>
            Invite friends
          </button>
          {invite && <Panel label="Invite" onBack={() => setInvite(false)} />}
        </>
      );
    }
    render(<Success />);
    await userEvent.click(screen.getByRole('button', { name: 'Invite friends' }));
    await back();
    expect(screen.queryByRole('dialog', { name: 'Invite' })).not.toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    await back();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(page()).toBe('book');
  });

  it('Forward onto the entry of a sheet closed by Back does not close the sheet under it', async () => {
    const onDone = vi.fn();
    function Success() {
      useCloseOnBack(true, onDone);
      const [invite, setInvite] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setInvite(true)}>
            Invite friends
          </button>
          {invite && <Panel label="Invite" onBack={() => setInvite(false)} />}
        </>
      );
    }
    render(<Success />);
    const success = mark();
    await userEvent.click(screen.getByRole('button', { name: 'Invite friends' }));
    await back();
    await forward();
    // Round 4: nothing is open for the Invite entry any more, so the page steps back off it,
    // onto "You're in!"'s own entry (a Forward that changes nothing; no dead entry is left).
    await waitFor(() => expect(mark()).toBe(success));
    await settle();
    expect(onDone).not.toHaveBeenCalled();
    await back();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(page()).toBe('book');
  });

  it('isSheetEntry is false on an ordinary entry', () => {
    expect(isSheetEntry()).toBe(false);
  });

  it('sheetEntryGoingOff: false while the sheet is open, true from its close until its entry is off', async () => {
    expect(sheetEntryGoingOff()).toBe(false);
    const view = renderHook(() => useCloseOnBack(true, () => {}));
    expect(isSheetEntry()).toBe(true);
    expect(sheetEntryGoingOff()).toBe(false);
    view.unmount(); // closed another way (Done)
    expect(isSheetEntry()).toBe(true);
    expect(sheetEntryGoingOff()).toBe(true);
    await settle();
    expect(isSheetEntry()).toBe(false);
    expect(sheetEntryGoingOff()).toBe(false);
    expect(page()).toBe('book');
  });
});

/*
 * Review of #354, round 4 (student-r3-1, student-r3-4, shared-r3-2): a sheet closed (by Back,
 * Close or Done) leaves its entry in history as a Forward one. Forward landed on it and nothing
 * took it off; `sheetEntryGoingOff()` still said it was on its way off, so Book a court held every
 * link for a Back that never came. Now the page steps back off such an entry at once (Forward
 * changes nothing), and only an entry really on its way off counts as going off.
 */
describe('useCloseOnBack: Forward onto the entry of a sheet that has closed', () => {
  function Page({ withClose = false }: { withClose?: boolean }) {
    const [open, setOpen] = useState(true);
    return open ? (
      <>
        <Panel onBack={() => setOpen(false)} />
        {withClose && (
          <button type="button" onClick={() => setOpen(false)}>
            Close
          </button>
        )}
      </>
    ) : (
      <p>Board</p>
    );
  }

  it('closed by Back, then Forward: it steps back off that entry, and the next Back leaves', async () => {
    render(<Page />);
    await back();
    expect(screen.getByText('Board')).toBeInTheDocument();
    await forward();
    await waitFor(() => expect(mark()).toBeUndefined());
    expect(page()).toBe('book');
    expect(isSheetEntry()).toBe(false);
    expect(sheetEntryGoingOff()).toBe(false);
    await back();
    expect(page()).toBe('before');
  });

  it('closed another way (Close, Done), then Forward: the same', async () => {
    render(<Page withClose />);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(mark()).toBeUndefined());
    await forward();
    await waitFor(() => expect(mark()).toBeUndefined());
    expect(page()).toBe('book');
    await back();
    expect(page()).toBe('before');
  });

  it('while that step is on its way the entry counts as going off, and only until it is off', async () => {
    render(<Page />);
    await back();
    const seen: boolean[] = [];
    // Registered after the module's own listener: sees the moment straight after landing.
    window.addEventListener('popstate', () => seen.push(sheetEntryGoingOff()), { once: true });
    await forward();
    expect(seen).toEqual([true]);
    await waitFor(() => expect(mark()).toBeUndefined());
    expect(sheetEntryGoingOff()).toBe(false);
  });

  it('Forward onto an earlier page load’s entry, in a load that started on an ordinary entry', async () => {
    // Back to the board, a reload there (no mark: nothing to step off as it starts), then Forward.
    window.history.pushState({ page: 'book', __sheet: 'earlier9:1' }, '');
    await back();
    vi.resetModules();
    await act(() => import('./useCloseOnBack'));
    await settle();
    expect(page()).toBe('book');
    await forward();
    await waitFor(() => expect(mark()).toBeUndefined());
    expect(page()).toBe('book');
    await back();
    expect(page()).toBe('before');
  });
});

/*
 * Review of #354, round 3 (student-r2-6): the entries a sheet adds outlive the page load. After a
 * reload (pull to refresh, the "Reload" toast) or a tab the phone discarded and restored on
 * "You're in!", the board showed on that entry, so the first Back went /book → /book and did
 * nothing (twice with the Invite sheet open). The History API cannot delete an entry; the next
 * best thing is to step back off each one as the page starts, and off one Forward lands on.
 * Simulated with a fresh copy of the module for each page load.
 */
describe('useCloseOnBack: entries left by an earlier page load', () => {
  async function load() {
    vi.resetModules();
    return act(() => import('./useCloseOnBack'));
  }

  it('a page load on such an entry steps back off it, so the first Back leaves the page', async () => {
    window.history.pushState({ page: 'book', __sheet: 'earlier1:1' }, '');
    await load();
    await waitFor(() => expect(mark()).toBeUndefined());
    expect(page()).toBe('book');
    await back();
    expect(page()).toBe('before');
  });

  it('two such entries (the Invite sheet was open on "You’re in!") are both stepped over', async () => {
    window.history.pushState({ page: 'book', __sheet: 'earlier2:1' }, '');
    window.history.pushState({ page: 'book', __sheet: 'earlier2:2' }, '');
    await load();
    await waitFor(() => expect(mark()).toBeUndefined());
    expect(page()).toBe('book');
    await back();
    expect(page()).toBe('before');
  });

  it('Forward onto one of them steps back off it again', async () => {
    window.history.pushState({ page: 'book', __sheet: 'earlier3:1' }, '');
    await load();
    await waitFor(() => expect(mark()).toBeUndefined());
    await forward();
    await waitFor(() => expect(mark()).toBeUndefined());
    expect(page()).toBe('book');
    await back();
    expect(page()).toBe('before');
  });

  it('a page load on an ordinary entry moves nothing', async () => {
    const before = window.history.length;
    const moved = vi.fn();
    window.addEventListener('popstate', moved);
    await load();
    await settle();
    window.removeEventListener('popstate', moved);
    expect(moved).not.toHaveBeenCalled();
    expect(page()).toBe('book');
    expect(window.history.length).toBe(before);
  });

  it('isSheetEntry is false once the page has stepped off an earlier load’s entry', async () => {
    window.history.pushState({ page: 'book', __sheet: 'earlier4:1' }, '');
    const thisLoad = await load();
    await waitFor(() => expect(mark()).toBeUndefined());
    expect(thisLoad.isSheetEntry()).toBe(false);
  });
});
