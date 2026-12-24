import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

  it('Sports: closing "Add a sport" puts focus on the page heading, not <body>', async () => {
    renderApp('/admin/sports', { persona: 'super_admin' });
    const add = await screen.findByRole('button', { name: 'Add a sport' });
    const pageHeading = screen.getByRole('heading', { level: 1 });
    blurAll();
    fireEvent.click(add); // a tap: focus stays on <body>
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Add a sport' })).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(pageHeading).toHaveFocus();
  }, 30_000);
});
