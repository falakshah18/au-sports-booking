import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';
import { Sheet } from './Sheet';

/*
 * Review of #354, round 3: when a sheet closes, focus goes back to what had focus when it opened
 * (WCAG 2.4.3). If that was <body> (the sheet opened from a timer, a link in the address, or
 * after focus was already lost), it went back to <body>. <body> now counts as no opener: focus
 * goes to the page heading, or to the sheet underneath when one is still open, as it already did
 * when the opener had gone. Never <body>, never behind an open sheet.
 */

let setOpen: (names: string[]) => void;

function Page() {
  const [open, setOpenState] = useState<string[]>([]);
  useEffect(() => {
    setOpen = setOpenState;
  }, []);
  return (
    <main id="main">
      <h1>Today</h1>
      <button type="button" onClick={() => setOpenState(['Roster'])}>
        Open roster
      </button>
      <Sheet
        open={open.includes('Roster')}
        onClose={() => setOpenState([])}
        title="Roster"
        footer={
          <button type="button" onClick={() => setOpenState(['Roster', 'Cancel'])}>
            Cancel this booking…
          </button>
        }
      >
        <p>Roster sheet</p>
      </Sheet>
      <Sheet
        open={open.includes('Cancel')}
        onClose={() => setOpenState(['Roster'])}
        title="Cancel"
        closeLabel="Keep the booking"
      >
        <p>Cancel sheet</p>
      </Sheet>
    </main>
  );
}

const heading = () => screen.getByRole('heading', { level: 1, name: 'Today' });
const sheet = (name: string) => screen.getByRole('dialog', { name });

function blurAll() {
  (document.activeElement as HTMLElement | null)?.blur();
  expect(document.activeElement).toBe(document.body);
}

/**
 * Every focus() call from now on, with its options. jsdom never scrolls, so a call without
 * `preventScroll: true` stands for a page that would jump to the element (review of #354,
 * shared-r3-1: Safari scrolled back to the page heading when a sheet closed).
 */
function watchFocusCalls() {
  const calls: { element: HTMLElement; options?: FocusOptions }[] = [];
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'focus')!.value as (
    this: HTMLElement,
    options?: FocusOptions,
  ) => void;
  const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    calls.push({ element: this, options });
    original.call(this, options);
  });
  return {
    calls,
    /** The calls that would scroll the page to their element. */
    scrolling: () => calls.filter((call) => call.options?.preventScroll !== true),
    stop: () => spy.mockRestore(),
  };
}

describe('useFocusTrap: a sheet that opened while focus was on <body>', () => {
  it('closing it puts focus on the page heading, not <body>', () => {
    render(<Page />);
    blurAll();
    act(() => setOpen(['Roster']));
    expect(sheet('Roster').contains(document.activeElement)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('Esc does the same', () => {
    render(<Page />);
    blurAll();
    act(() => setOpen(['Roster']));

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(heading()).toHaveFocus();
  });

  it('closing a top sheet that opened while focus was on <body> keeps focus in the sheet under it', () => {
    render(<Page />);
    act(() => setOpen(['Roster']));
    blurAll(); // focus lost inside the roster (a refetch removed the focused row, say)
    act(() => setOpen(['Roster', 'Cancel']));

    fireEvent.click(screen.getByRole('button', { name: 'Keep the booking' }));

    expect(screen.queryByRole('dialog', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(sheet('Roster').contains(document.activeElement)).toBe(true);
    expect(heading()).not.toHaveFocus();
  });

  it('closing a top sheet whose opener has gone keeps focus in the sheet under it, not behind it', () => {
    render(<Page />);
    act(() => setOpen(['Roster']));
    const opener = screen.getByRole('button', { name: 'Cancel this booking…' });
    opener.focus();
    fireEvent.click(opener);
    expect(sheet('Cancel').contains(document.activeElement)).toBe(true);
    opener.remove(); // the roster re-rendered without it

    fireEvent.click(screen.getByRole('button', { name: 'Keep the booking' }));

    expect(sheet('Roster').contains(document.activeElement)).toBe(true);
  });
});

/*
 * Review of #354, round 4 (shared-r3-1). Safari (macOS, iOS, iPadOS) and Firefox on a Mac do not
 * focus a button that is clicked or tapped, so a sheet opened that way opens with focus on
 * <body>. Round 3 then sent focus to the page heading on close, and the page jumped back to the
 * top. Now the control that was tapped counts as the opener, and closing a sheet never scrolls.
 */
function LongPage() {
  const [open, setOpenState] = useState(false);
  const [rows, setRows] = useState(['Row 1', 'Row 2', 'Row 3']);
  return (
    <main id="main">
      <h1>My bookings</h1>
      <label>
        Search <input />
      </label>
      <ul>
        {rows.map((row) => (
          <li key={row}>
            {row}{' '}
            <button type="button" onClick={() => setOpenState(true)}>
              Invite friends to {row}
            </button>
          </li>
        ))}
      </ul>
      <Sheet open={open} onClose={() => setOpenState(false)} title="Invite friends">
        <button type="button" onClick={() => setRows((r) => r.slice(0, 2))}>
          Remove Row 3
        </button>
      </Sheet>
    </main>
  );
}

const longHeading = () => screen.getByRole('heading', { level: 1, name: 'My bookings' });
const inviteRow3 = () => screen.getByRole('button', { name: 'Invite friends to Row 3' });

describe('useFocusTrap: a sheet opened by a tap (focus left on <body>)', () => {
  it('closing it puts focus back on the tapped control, without scrolling', () => {
    render(<LongPage />);
    blurAll();
    fireEvent.click(inviteRow3()); // a tap in Safari: focus stays on <body>
    expect(sheet('Invite friends').contains(document.activeElement)).toBe(true);
    const focusCalls = watchFocusCalls();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(inviteRow3()).toHaveFocus();
    expect(focusCalls.scrolling()).toEqual([]);
    focusCalls.stop();
  });

  it('the Close button, tapped too, does the same', () => {
    render(<LongPage />);
    blurAll();
    fireEvent.click(inviteRow3());
    const focusCalls = watchFocusCalls();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(inviteRow3()).toHaveFocus();
    expect(focusCalls.scrolling()).toEqual([]);
    focusCalls.stop();
  });

  it('the tapped control gone (its row removed): the page heading, still without scrolling', () => {
    render(<LongPage />);
    blurAll();
    fireEvent.click(inviteRow3());
    fireEvent.click(screen.getByRole('button', { name: 'Remove Row 3' }));
    const focusCalls = watchFocusCalls();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(longHeading()).toHaveFocus();
    expect(focusCalls.scrolling()).toEqual([]);
    focusCalls.stop();
  });

  it('the tapped control turned off meanwhile (disabled): the page heading, not <body>, no jump', () => {
    render(<LongPage />);
    blurAll();
    fireEvent.click(inviteRow3());
    act(() => inviteRow3().setAttribute('disabled', ''));
    const focusCalls = watchFocusCalls();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(document.activeElement).not.toBe(document.body);
    expect(longHeading()).toHaveFocus();
    expect(focusCalls.scrolling()).toEqual([]);
    focusCalls.stop();
  });

  it('a tap on something that is not a control does not count: back where focus was', () => {
    render(<Page />);
    const opener = screen.getByRole('button', { name: 'Open roster' });
    opener.focus();
    fireEvent.click(heading()); // plain text: Safari leaves focus where it was

    act(() => setOpen(['Roster'])); // opened by something else (a timer, say)
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(opener).toHaveFocus();
  });

  it('tapped while typing in a field: back on the tapped control, not the field', () => {
    render(<LongPage />);
    screen.getByRole('textbox', { name: 'Search' }).focus();
    fireEvent.click(inviteRow3()); // Safari: focus stays in the field

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(inviteRow3()).toHaveFocus();
  });

  it('a tap long before, with focus moved since, is not taken for the opener', () => {
    render(<Page />);
    const opener = screen.getByRole('button', { name: 'Open roster' });
    blurAll();
    fireEvent.click(opener); // opens the roster by a tap
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(opener).toHaveFocus();
    blurAll(); // focus lost again (a refetch removed it, say); then a timer opens the roster

    act(() => setOpen(['Roster']));
    act(() => setOpen([]));

    // The earlier tap was followed by focus moving (back onto the opener): it does not count.
    expect(heading()).toHaveFocus();
  });

  it('a tap inside the roster on "Cancel this booking…": closing Cancel goes back to it', () => {
    render(<Page />);
    act(() => setOpen(['Roster']));
    const inRoster = screen.getByRole('button', { name: 'Cancel this booking…' });
    fireEvent.click(inRoster); // focus stays where the roster put it
    expect(sheet('Cancel').contains(document.activeElement)).toBe(true);
    const focusCalls = watchFocusCalls();

    fireEvent.click(screen.getByRole('button', { name: 'Keep the booking' }));

    expect(inRoster).toHaveFocus();
    expect(focusCalls.scrolling()).toEqual([]);
    focusCalls.stop();
  });
});

describe('useFocusTrap: closing a sheet never scrolls the page', () => {
  it('opened from a focused control (keyboard): back on it without scrolling', () => {
    render(<LongPage />);
    inviteRow3().focus();
    fireEvent.click(inviteRow3());
    const focusCalls = watchFocusCalls();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(inviteRow3()).toHaveFocus();
    expect(focusCalls.scrolling()).toEqual([]);
    focusCalls.stop();
  });

  it('opened with focus on <body> and nothing tapped: the heading, without scrolling', () => {
    render(<Page />);
    blurAll();
    act(() => setOpen(['Roster']));
    const focusCalls = watchFocusCalls();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(heading()).toHaveFocus();
    expect(focusCalls.scrolling()).toEqual([]);
    focusCalls.stop();
  });

  it('a top sheet whose opener has gone: the sheet under it, without scrolling', () => {
    render(<Page />);
    act(() => setOpen(['Roster']));
    const opener = screen.getByRole('button', { name: 'Cancel this booking…' });
    opener.focus();
    fireEvent.click(opener);
    opener.remove();
    const focusCalls = watchFocusCalls();

    fireEvent.click(screen.getByRole('button', { name: 'Keep the booking' }));

    expect(sheet('Roster').contains(document.activeElement)).toBe(true);
    expect(focusCalls.scrolling()).toEqual([]);
    focusCalls.stop();
  });

  it('an opener removed a moment after closing (a refetch): the heading, without scrolling', async () => {
    render(<LongPage />);
    inviteRow3().focus();
    fireEvent.click(inviteRow3());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(inviteRow3()).toHaveFocus();
    const focusCalls = watchFocusCalls();

    act(() => inviteRow3().closest('li')!.remove());
    await act(async () => {
      await Promise.resolve(); // the MutationObserver runs
    });

    expect(longHeading()).toHaveFocus();
    expect(focusCalls.scrolling()).toEqual([]);
    focusCalls.stop();
  });
});

describe('useFocusTrap: both sheets close at once', () => {
  it('opened from <body>: focus ends on the page heading', () => {
    render(<Page />);
    blurAll();
    act(() => setOpen(['Roster']));
    act(() => setOpen(['Roster', 'Cancel']));

    act(() => setOpen([]));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(heading()).toHaveFocus();
  });

  it('opened from a page control: focus ends back on it', () => {
    render(<Page />);
    const opener = screen.getByRole('button', { name: 'Open roster' });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel this booking…' }));

    act(() => setOpen([]));

    expect(opener).toHaveFocus();
  });
});

describe('useFocusTrap: the opener is still there (unchanged)', () => {
  it('closing puts focus back on the control that opened it', () => {
    render(<Page />);
    const opener = screen.getByRole('button', { name: 'Open roster' });
    opener.focus();
    fireEvent.click(opener);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(opener).toHaveFocus();
  });

  it('a top sheet closes back onto the control in the sheet under it', () => {
    render(<Page />);
    act(() => setOpen(['Roster']));
    const opener = screen.getByRole('button', { name: 'Cancel this booking…' });
    opener.focus();
    fireEvent.click(opener);

    fireEvent.click(screen.getByRole('button', { name: 'Keep the booking' }));

    expect(opener).toHaveFocus();
  });

  it('an opener that has gone sends focus to the page heading (no sheet left)', () => {
    render(<Page />);
    const opener = screen.getByRole('button', { name: 'Open roster' });
    opener.focus();
    fireEvent.click(opener);
    opener.remove();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(heading()).toHaveFocus();
  });
});

/*
 * The real app (MSW mock backend). Safari and iOS do not focus a button that is tapped or
 * clicked, so a sheet opened that way opens with focus on <body>.
 */
describe('useFocusTrap in the app: a sheet opened by a tap in Safari', () => {
  beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
  beforeEach(() => resetDb());
  afterEach(() => server.resetHandlers());
  afterAll(() => server.close());

  it('Sports: closing "Add a sport" puts focus back on it, not <body>, without scrolling', async () => {
    renderApp('/admin/sports', { persona: 'super_admin' });
    const add = await screen.findByRole('button', { name: 'Add a sport' });
    blurAll();
    fireEvent.click(add); // a tap: focus stays on <body>
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    const focusCalls = watchFocusCalls();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Add a sport' })).not.toBeInTheDocument();
    expect(add).toHaveFocus();
    expect(focusCalls.scrolling()).toEqual([]);
    focusCalls.stop();
  }, 30_000);

  it('My bookings: Invite friends tapped on a booking, then Close: back on that button, no jump', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom has no canvas
    try {
      renderApp('/my-bookings', { persona: 'student_approved' });
      const list = await screen.findByRole(
        'list',
        { name: 'Upcoming bookings' },
        { timeout: 15_000 },
      );
      const invite = within(list).getAllByRole('button', { name: 'Invite friends' }).at(-1)!;
      blurAll();
      fireEvent.click(invite); // a tap in Safari
      const dialog = await screen.findByRole('dialog', { name: 'Invite friends' });
      const focusCalls = watchFocusCalls();

      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);

      expect(screen.queryByRole('dialog', { name: 'Invite friends' })).not.toBeInTheDocument();
      expect(invite).toHaveFocus();
      expect(focusCalls.scrolling()).toEqual([]);
      focusCalls.stop();
    } finally {
      quiet.mockRestore();
    }
  }, 30_000);
});
