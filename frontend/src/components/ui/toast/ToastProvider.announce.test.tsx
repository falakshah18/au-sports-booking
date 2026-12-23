import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { Sheet } from '../Sheet';
import type { ToastApi, ToastOptions } from './toastContext';
import { ToastProvider } from './ToastProvider';
import { useToast } from './useToast';

/*
 * Review of PR #354 (shared-1, 23 Dec 2026). Toasts move into an open sheet (raters, 22 Dec), so
 * the live regions followed the sheet. A toast shown in the same update that closes the sheet
 * (CancelSpotSheet: "Your 6 PM booking is cancelled." then close(); BookPage: the Book sheet
 * closes and "Booked. Undo" shows) went into the sheet's regions as they left the page, and then
 * into a brand-new region at the bottom of the screen that already held it. A live region that
 * arrives with its text already inside is not reliably read out (NVDA and JAWS in Chrome), so
 * screen-reader users heard nothing. On main both regions were always in the page.
 *
 * jsdom has no screen reader, so these tests check the DOM rule screen readers follow: a message
 * is read out when it is added to a live region that was already in the page and stays there.
 * It must be read out once, not again each time a sheet opening or closing moves it.
 */

/**
 * Counts how often `text` is added to a live region that was in the page when the watch began
 * and still is: what a screen reader reads out. Text that arrives inside a new region, or in a
 * region that left the page in the same update, is not counted.
 */
function watchReadOuts() {
  const before = new Set(document.querySelectorAll('[aria-live]'));
  const seen: MutationRecord[] = [];
  // Records delivered at a microtask checkpoint (an async act) plus any still queued.
  const observer = new MutationObserver((records) => seen.push(...records));
  observer.observe(document.body, { childList: true, subtree: true });
  return (text: string) => {
    const records = [...seen, ...observer.takeRecords()];
    observer.disconnect();
    let count = 0;
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : null;
      const region = target?.closest('[aria-live]');
      if (!region || !region.isConnected || !before.has(region)) continue;
      for (const node of record.addedNodes) if (node.textContent?.includes(text)) count += 1;
    }
    return count;
  };
}

/** The live region a message is in now, or null. */
const regionOf = (text: string) => screen.getByText(text).closest('[aria-live]');

let api: ToastApi;
let setSheet: (open: string | null) => void;

/**
 * A page with up to two sheets ("First" and, on top of it, "Second"). The First sheet's footer
 * button does what CancelSpotSheet's onSuccess does: show a toast and close, in one handler.
 */
function Page({ closingToast = { message: 'Your 6 PM booking is cancelled.' } as ToastOptions }) {
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    api = toast;
    setSheet = setOpen;
  }, [toast]);
  return (
    <>
      <p>Page</p>
      <Sheet
        open={open === 'first' || open === 'both'}
        onClose={() => setOpen(null)}
        title="First"
        footer={
          <button
            type="button"
            onClick={() => {
              toast.show(closingToast);
              setOpen(null);
            }}
          >
            Yes, cancel it
          </button>
        }
      >
        <p>First sheet</p>
      </Sheet>
      <Sheet open={open === 'both'} onClose={() => setOpen('first')} title="Second">
        <p>Second sheet</p>
      </Sheet>
    </>
  );
}

function renderPage(props: Parameters<typeof Page>[0] = {}) {
  return render(
    <ToastProvider>
      <Page {...props} />
    </ToastProvider>,
  );
}

const show = (options: ToastOptions) => act(() => void api.show(options));
const open = (which: string | null) => act(() => setSheet(which));

describe('toasts are read out once, also when a sheet opens or closes in the same update', () => {
  it('control: with no sheet open, a toast lands in a region that was already in the page', () => {
    renderPage();
    const readOuts = watchReadOuts();
    show({ message: 'Saved.' });
    expect(readOuts('Saved.')).toBe(1);
  });

  it('a toast shown as the sheet closes (CancelSpotSheet) is read out in a region already there', () => {
    renderPage();
    open('first');
    const before = new Set(document.querySelectorAll('[aria-live]'));
    const readOuts = watchReadOuts();

    fireEvent.click(screen.getByRole('button', { name: 'Yes, cancel it' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(readOuts('Your 6 PM booking is cancelled.')).toBe(1);
    const region = regionOf('Your 6 PM booking is cancelled.');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(before.has(region!)).toBe(true);
    expect(region!.isConnected).toBe(true);
    // Still at the bottom of the screen, where it was before the sheet moved it.
    expect(screen.getByText('Your 6 PM booking is cancelled.').closest('.fixed')).not.toBeNull();
  });

  it('an error shown as the sheet closes interrupts from the assertive region already there', () => {
    renderPage({ closingToast: { message: "We couldn't cancel it.", tone: 'danger' } });
    open('first');
    const before = new Set(document.querySelectorAll('[aria-live]'));
    const readOuts = watchReadOuts();

    fireEvent.click(screen.getByRole('button', { name: 'Yes, cancel it' }));

    expect(readOuts("We couldn't cancel it.")).toBe(1);
    const region = regionOf("We couldn't cancel it.");
    expect(region).toHaveAttribute('aria-live', 'assertive');
    expect(before.has(region!)).toBe(true);
  });

  it('a toast and a close sent from a request callback (not a click) are read out too', async () => {
    renderPage();
    open('first');
    const readOuts = watchReadOuts();

    // A mutation's onSuccess runs after a promise, outside React's event batching.
    await act(async () => {
      await Promise.resolve();
      api.show({ message: 'Booked. Undo within 10 s' });
      setSheet(null);
    });

    expect(readOuts('Booked. Undo within 10 s')).toBe(1);
    expect(regionOf('Booked. Undo within 10 s')).not.toBeNull();
  });

  it('a toast shown while a sheet is open is read out inside the sheet (its focus trap)', () => {
    renderPage();
    open('first');
    const dialog = screen.getByRole('dialog', { name: 'First' });
    const readOuts = watchReadOuts();

    show({ message: 'Link copied.' });

    expect(readOuts('Link copied.')).toBe(1);
    expect(dialog.contains(regionOf('Link copied.'))).toBe(true);
  });

  it('a toast already on screen is not read out again when a sheet opens, nor when it closes', () => {
    renderPage();
    show({ message: 'Booked. Undo within 10 s', action: { label: 'Undo', onClick: () => {} } });

    let readOuts = watchReadOuts();
    open('first');
    const dialog = screen.getByRole('dialog', { name: 'First' });
    // Moved into the sheet, above its buttons, and still usable there.
    expect(within(dialog).getByText('Booked. Undo within 10 s')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    expect(readOuts('Booked. Undo within 10 s')).toBe(0);

    readOuts = watchReadOuts();
    open(null);
    expect(screen.getByText('Booked. Undo within 10 s').closest('.fixed')).not.toBeNull();
    expect(readOuts('Booked. Undo within 10 s')).toBe(0);

    // And again: a second open and close does not put it back in a live region either.
    readOuts = watchReadOuts();
    open('first');
    open(null);
    expect(readOuts('Booked. Undo within 10 s')).toBe(0);
    expect(regionOf('Booked. Undo within 10 s')).toBeNull();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('a toast shown inside a sheet is not read out again when the sheet closes', () => {
    let undone = 0;
    renderPage();
    open('first');
    show({ message: 'Link copied.', action: { label: 'Undo', onClick: () => (undone += 1) } });

    const readOuts = watchReadOuts();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(readOuts('Link copied.')).toBe(0);
    // Still on screen, at the bottom, and its buttons still work.
    expect(screen.getByText('Link copied.').closest('.fixed')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undone).toBe(1);
    expect(screen.queryByText('Link copied.')).not.toBeInTheDocument();
  });

  it('showing the same id again reads the new message out, wherever the old one had moved', () => {
    renderPage();
    show({ id: 'save', message: 'Saving…' });
    open('first');
    open(null);

    const readOuts = watchReadOuts();
    show({ id: 'save', message: 'Saved.' });

    expect(readOuts('Saved.')).toBe(1);
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument();
  });

  it('with a sheet on top of a sheet, a toast moves to the top one without a second read-out', () => {
    renderPage();
    open('first');
    show({ message: 'Link copied.' });

    let readOuts = watchReadOuts();
    open('both');
    const second = screen.getByRole('dialog', { name: 'Second' });
    expect(within(second).getByText('Link copied.')).toBeInTheDocument();
    expect(readOuts('Link copied.')).toBe(0);

    readOuts = watchReadOuts();
    open('first');
    expect(
      within(screen.getByRole('dialog', { name: 'First' })).getByText('Link copied.'),
    ).toBeInTheDocument();
    expect(readOuts('Link copied.')).toBe(0);

    // A new toast in the sheet underneath is read out there.
    readOuts = watchReadOuts();
    show({ message: 'Saved.' });
    expect(readOuts('Saved.')).toBe(1);
  });

  it("the page's two live regions are the same nodes before, during and after a sheet", () => {
    const { container } = renderPage();
    const polite = container.querySelector('[aria-live="polite"]');
    const assertive = container.querySelector('[aria-live="assertive"]');
    open('first');
    expect(polite!.isConnected).toBe(true);
    expect(assertive!.isConnected).toBe(true);
    open(null);
    expect(container.querySelector('[aria-live="polite"]')).toBe(polite);
    expect(container.querySelector('[aria-live="assertive"]')).toBe(assertive);
  });
});
