import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sheet } from '../Sheet';
import { watchReadOuts } from './readOuts.testUtils';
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
 * Round 2 (shared-r2-1): with a sheet on top of a sheet (Today: the cancel sheet over the roster
 * sheet), a toast shown as the top sheet closed went into brand-new regions in the sheet under
 * it, because only the top sheet had any. Every open sheet now keeps its regions.
 *
 * See readOuts.testUtils.ts for what counts as "read out". It must happen once, not again each
 * time a sheet opening or closing moves the toast.
 */

const SHEETS = ['First', 'Second', 'Third'] as const;
type Name = (typeof SHEETS)[number];

let api: ToastApi;
let setStack: (stack: Name[]) => void;

/**
 * A page with up to three sheets, stacked in this order. Each sheet's footer button does what
 * CancelSpotSheet's onSuccess and CancelBookingSheet's submit do: show a toast and close that
 * sheet, in one handler.
 */
function Page({ closingToast = { message: 'Your 6 PM booking is cancelled.' } as ToastOptions }) {
  const toast = useToast();
  const [stack, setOpen] = useState<Name[]>([]);
  useEffect(() => {
    api = toast;
    setStack = setOpen;
  }, [toast]);
  const close = (name: Name) => setOpen((current) => current.filter((open) => open !== name));
  return (
    <>
      <p>Page</p>
      {SHEETS.map((name) => (
        <Sheet
          key={name}
          open={stack.includes(name)}
          onClose={() => close(name)}
          title={name}
          footer={
            <button
              type="button"
              onClick={() => {
                toast.show(closingToast);
                close(name);
              }}
            >
              Yes, cancel it
            </button>
          }
        >
          <p>{name} sheet</p>
        </Sheet>
      ))}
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

/** A person takes a moment between taps: well past the time a new sheet's regions need. */
const settle = () => act(() => void vi.advanceTimersByTime(300));
const open = (...names: Name[]) => {
  act(() => setStack(names));
  settle();
};
const show = (options: ToastOptions) => act(() => void api.show(options));
const sheet = (name: Name) => screen.getByRole('dialog', { name });
const confirmIn = (name: Name) =>
  fireEvent.click(within(sheet(name)).getByRole('button', { name: 'Yes, cancel it' }));
/** The live region a message is in now, or null. */
const regionOf = (text: string) => screen.getByText(text).closest('[aria-live]');
const liveRegions = () => new Set(document.querySelectorAll('[aria-live]'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('toasts are read out once, also when a sheet opens or closes in the same update', () => {
  it('control: with no sheet open, a toast lands in a region that was already in the page', () => {
    renderPage();
    const heard = watchReadOuts();
    show({ message: 'Saved.' });
    expect(heard.count('Saved.')).toBe(1);
  });

  it('a toast shown as the sheet closes (CancelSpotSheet) is read out in a region already there', () => {
    renderPage();
    open('First');
    const before = liveRegions();
    const heard = watchReadOuts();

    confirmIn('First');
    heard.frame();
    settle();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(heard.count('Your 6 PM booking is cancelled.')).toBe(1);
    const region = regionOf('Your 6 PM booking is cancelled.');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(before.has(region!)).toBe(true);
    expect(region!.isConnected).toBe(true);
    // Still at the bottom of the screen, where it was before the sheet moved it.
    expect(screen.getByText('Your 6 PM booking is cancelled.').closest('.fixed')).not.toBeNull();
  });

  it('an error shown as the sheet closes interrupts from the assertive region already there', () => {
    renderPage({ closingToast: { message: "We couldn't cancel it.", tone: 'danger' } });
    open('First');
    const before = liveRegions();
    const heard = watchReadOuts();

    confirmIn('First');
    heard.frame();
    settle();

    expect(heard.count("We couldn't cancel it.")).toBe(1);
    const region = regionOf("We couldn't cancel it.");
    expect(region).toHaveAttribute('aria-live', 'assertive');
    expect(before.has(region!)).toBe(true);
  });

  it('a toast and a close sent from a request callback (not a click) are read out too', async () => {
    renderPage();
    open('First');
    const heard = watchReadOuts();

    // A mutation's onSuccess runs after a promise, outside React's event batching.
    await act(async () => {
      await Promise.resolve();
      api.show({ message: 'Booked. Undo within 10 s' });
      setStack([]);
    });
    heard.frame();
    settle();

    expect(heard.count('Booked. Undo within 10 s')).toBe(1);
    expect(regionOf('Booked. Undo within 10 s')).not.toBeNull();
  });

  it('a toast shown while a sheet is open is read out inside the sheet (its focus trap)', () => {
    renderPage();
    open('First');
    const heard = watchReadOuts();

    show({ message: 'Link copied.' });

    expect(heard.count('Link copied.')).toBe(1);
    expect(sheet('First').contains(regionOf('Link copied.'))).toBe(true);
  });

  it('a toast already on screen is not read out again when a sheet opens, nor when it closes', () => {
    renderPage();
    show({ message: 'Booked. Undo within 10 s', action: { label: 'Undo', onClick: () => {} } });

    let heard = watchReadOuts();
    open('First');
    // Moved into the sheet, above its buttons, and still usable there.
    expect(within(sheet('First')).getByText('Booked. Undo within 10 s')).toBeInTheDocument();
    expect(within(sheet('First')).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    expect(heard.count('Booked. Undo within 10 s')).toBe(0);

    heard = watchReadOuts();
    open();
    expect(screen.getByText('Booked. Undo within 10 s').closest('.fixed')).not.toBeNull();
    expect(heard.count('Booked. Undo within 10 s')).toBe(0);

    // And again: a second open and close does not put it back in a live region either.
    heard = watchReadOuts();
    open('First');
    open();
    expect(heard.count('Booked. Undo within 10 s')).toBe(0);
    expect(regionOf('Booked. Undo within 10 s')).toBeNull();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('a toast shown inside a sheet is not read out again when the sheet closes', () => {
    let undone = 0;
    renderPage();
    open('First');
    show({ message: 'Link copied.', action: { label: 'Undo', onClick: () => (undone += 1) } });

    const heard = watchReadOuts();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    settle();

    expect(heard.count('Link copied.')).toBe(0);
    // Still on screen, at the bottom, and its buttons still work.
    expect(screen.getByText('Link copied.').closest('.fixed')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undone).toBe(1);
    expect(screen.queryByText('Link copied.')).not.toBeInTheDocument();
  });

  it('showing the same id again reads the new message out, wherever the old one had moved', () => {
    renderPage();
    show({ id: 'save', message: 'Saving…' });
    open('First');
    open();

    const heard = watchReadOuts();
    show({ id: 'save', message: 'Saved.' });

    expect(heard.count('Saved.')).toBe(1);
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument();
  });

  it('with a sheet on top of a sheet, a toast moves to the top one without a second read-out', () => {
    renderPage();
    open('First');
    show({ message: 'Link copied.' });

    let heard = watchReadOuts();
    open('First', 'Second');
    expect(within(sheet('Second')).getByText('Link copied.')).toBeInTheDocument();
    expect(heard.count('Link copied.')).toBe(0);

    heard = watchReadOuts();
    open('First');
    expect(within(sheet('First')).getByText('Link copied.')).toBeInTheDocument();
    expect(heard.count('Link copied.')).toBe(0);

    // A new toast in the sheet underneath is read out there.
    heard = watchReadOuts();
    show({ message: 'Saved.' });
    expect(heard.count('Saved.')).toBe(1);
  });

  it("the page's two live regions are the same nodes before, during and after a sheet", () => {
    const { container } = renderPage();
    const polite = container.querySelector('[aria-live="polite"]');
    const assertive = container.querySelector('[aria-live="assertive"]');
    open('First');
    expect(polite!.isConnected).toBe(true);
    expect(assertive!.isConnected).toBe(true);
    open();
    expect(container.querySelector('[aria-live="polite"]')).toBe(polite);
    expect(container.querySelector('[aria-live="assertive"]')).toBe(assertive);
  });
});

describe('a sheet on top of a sheet (Today: the cancel sheet over the roster sheet)', () => {
  it('a toast shown as the top sheet closes is read out in the sheet underneath', () => {
    renderPage({ closingToast: { message: 'Booking cancelled. Aisha will get an email.' } });
    open('First', 'Second');
    const before = liveRegions();
    const heard = watchReadOuts();

    confirmIn('Second');
    heard.frame();
    settle();

    expect(screen.queryByRole('dialog', { name: 'Second' })).not.toBeInTheDocument();
    expect(heard.count('Booking cancelled. Aisha will get an email.')).toBe(1);
    const region = regionOf('Booking cancelled. Aisha will get an email.');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(sheet('First').contains(region)).toBe(true);
    expect(before.has(region!)).toBe(true);
  });

  it('an error shown as the top sheet closes interrupts from the sheet underneath', () => {
    renderPage({ closingToast: { message: "We couldn't cancel it.", tone: 'danger' } });
    open('First', 'Second');
    const heard = watchReadOuts();

    confirmIn('Second');
    heard.frame();
    settle();

    expect(heard.count("We couldn't cancel it.")).toBe(1);
    const region = regionOf("We couldn't cancel it.");
    expect(region).toHaveAttribute('aria-live', 'assertive');
    expect(sheet('First').contains(region)).toBe(true);
  });

  it('from a request callback (await, then toast, then close), as useRosterActions does', async () => {
    renderPage();
    open('First', 'Second');
    const heard = watchReadOuts();

    await act(async () => {
      await Promise.resolve();
      api.show({ message: 'Booking cancelled. Aisha will get an email.' });
      await Promise.resolve();
      setStack(['First']);
    });
    heard.frame();
    settle();

    expect(heard.count('Booking cancelled. Aisha will get an email.')).toBe(1);
  });

  it('two toasts at once as the top sheet closes (an error and a message): each read out once', () => {
    renderPage();
    open('First', 'Second');
    const heard = watchReadOuts();

    act(() => {
      api.show({ message: 'Booking cancelled. Aisha will get an email.' });
      api.show({ message: "The email couldn't be sent.", tone: 'danger' });
      setStack(['First']);
    });
    heard.frame();
    settle();

    expect(heard.count('Booking cancelled. Aisha will get an email.')).toBe(1);
    expect(heard.count("The email couldn't be sent.")).toBe(1);
    expect(regionOf("The email couldn't be sent.")).toHaveAttribute('aria-live', 'assertive');
  });

  it('three sheets deep: closing the top one with a toast reads it out in the middle one', () => {
    renderPage();
    open('First', 'Second', 'Third');
    const heard = watchReadOuts();

    confirmIn('Third');
    heard.frame();
    settle();

    expect(heard.count('Your 6 PM booking is cancelled.')).toBe(1);
    expect(sheet('Second').contains(regionOf('Your 6 PM booking is cancelled.'))).toBe(true);
  });

  it('closing the top two sheets at once with a toast reads it out in the bottom one', () => {
    renderPage();
    open('First', 'Second', 'Third');
    const heard = watchReadOuts();

    act(() => {
      api.show({ message: 'Done.' });
      setStack(['First']);
    });
    heard.frame();
    settle();

    expect(heard.count('Done.')).toBe(1);
    expect(sheet('First').contains(regionOf('Done.'))).toBe(true);
  });

  it('the regions of the sheet underneath stay the same nodes while another sheet is on top', () => {
    renderPage();
    open('First');
    const inFirst = [...sheet('First').querySelectorAll('[aria-live]')];
    expect(inFirst).toHaveLength(2);
    open('First', 'Second');
    expect(inFirst.every((region) => region.isConnected)).toBe(true);
    open('First');
    expect([...sheet('First').querySelectorAll('[aria-live]')]).toEqual(inFirst);
  });
});

describe('a toast shown as a sheet opens, or as one sheet replaces another', () => {
  it('switching sheets (one closes, another opens) with a toast: read out once, in the new one', () => {
    renderPage();
    open('First');
    const heard = watchReadOuts();

    act(() => {
      api.show({ message: 'Saved. Now invite friends.' });
      setStack(['Second']);
    });
    heard.frame();
    settle();

    expect(heard.count('Saved. Now invite friends.')).toBe(1);
    expect(sheet('Second').contains(regionOf('Saved. Now invite friends.'))).toBe(true);
  });

  it('opening a sheet and showing a toast at once: read out once, inside the sheet', () => {
    renderPage();
    const heard = watchReadOuts();

    act(() => {
      api.show({ message: 'Booked.' });
      setStack(['First']);
    });
    heard.frame();
    settle();

    expect(heard.count('Booked.')).toBe(1);
    expect(sheet('First').contains(regionOf('Booked.'))).toBe(true);
  });

  it('opening a sheet on top of another with a toast at once: read out once, in the top one', () => {
    renderPage();
    open('First');
    const heard = watchReadOuts();

    act(() => {
      api.show({ message: 'Booked.' });
      setStack(['First', 'Second']);
    });
    heard.frame();
    settle();

    expect(heard.count('Booked.')).toBe(1);
    expect(sheet('Second').contains(regionOf('Booked.'))).toBe(true);
  });

  it('opening and closing a sheet in the same update with a toast: read out once, at the bottom', () => {
    renderPage();
    const heard = watchReadOuts();

    act(() => {
      setStack(['First']);
      api.show({ message: 'Booked.' });
      setStack([]);
    });
    heard.frame();
    settle();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(heard.count('Booked.')).toBe(1);
    expect(screen.getByText('Booked.').closest('.fixed')).not.toBeNull();
  });

  it('a toast shown the moment a sheet opens waits for its regions, then is read out once', () => {
    renderPage();
    act(() => setStack(['First']));
    const heard = watchReadOuts();

    show({ message: 'Link copied.' }); // before the sheet's regions are ready
    heard.frame();
    settle();

    expect(heard.count('Link copied.')).toBe(1);
    expect(within(sheet('First')).getByText('Link copied.')).toBeVisible();
  });

  it('a sheet that closes before its regions are ready leaves the toast at the bottom, read out', () => {
    renderPage();
    act(() => setStack(['First']));
    const heard = watchReadOuts();
    show({ message: 'Link copied.' });

    act(() => setStack([]));
    heard.frame();
    settle();

    expect(heard.count('Link copied.')).toBe(1);
    expect(screen.getByText('Link copied.').closest('.fixed')).not.toBeNull();
  });
});
