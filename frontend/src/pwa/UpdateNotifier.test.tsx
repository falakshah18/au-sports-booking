import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sheet, ToastProvider } from '@/components/ui';
import { watchReadOuts } from '@/components/ui/toast/readOuts.testUtils';
import { RELOAD_WAIT_MS, UpdateNotifier } from './UpdateNotifier';

function fakeUpdater(initial: boolean) {
  let ready = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => ready,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    applyUpdate: vi.fn(),
    start: vi.fn(),
    set(value: boolean) {
      ready = value;
      listeners.forEach((l) => l());
    },
  };
}

const renderIt = (updater: ReturnType<typeof fakeUpdater>) =>
  render(
    <ToastProvider>
      <UpdateNotifier updater={updater} />
    </ToastProvider>,
  );

describe('UpdateNotifier', () => {
  it('says nothing while the app is up to date', () => {
    renderIt(fakeUpdater(false));
    expect(screen.queryByText(/new version/i)).not.toBeInTheDocument();
  });

  it('offers a reload when a new version is ready, and swaps when asked', async () => {
    const updater = fakeUpdater(true);
    renderIt(updater);
    expect(await screen.findByText(/new version of the app is ready/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(updater.applyUpdate).toHaveBeenCalledTimes(1);
  });

  it('appears when the update arrives later, once, and stays until dismissed', async () => {
    const updater = fakeUpdater(false);
    renderIt(updater);
    updater.set(true);
    updater.set(true);
    expect(await screen.findAllByText(/new version of the app is ready/i)).toHaveLength(1);
  });
});

/*
 * Review of #354, round 3b: Reload took its own toast away, so keyboard focus fell to <body>; and
 * when the page did not reload (no new version waiting after all, the new version did not take
 * over, or "Stay on page" at the browser's "Leave site?" over an unsaved draft) nothing said so.
 * Now focus goes back where it came from (else the sheet the toast is in, else the page heading),
 * "Reloading…" shows meanwhile, and a page still here after RELOAD_WAIT_MS says the reload failed,
 * with Try again.
 */
const FAILED = "The app didn't reload. Try again, or close the app and open it again.";

function Page({ sheet = false }: { sheet?: boolean }) {
  const [open, setOpen] = useState(sheet);
  return (
    <main id="main">
      <h1>Book a court</h1>
      <label>
        Search <input />
      </label>
      <Sheet open={open} onClose={() => setOpen(false)} title="Invite friends">
        <button type="button">Copy message</button>
      </Sheet>
    </main>
  );
}

function renderPage({ sheet = false } = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const updater = fakeUpdater(true);
  const reload = vi.fn();
  const view = render(
    <ToastProvider>
      <Page sheet={sheet} />
      <UpdateNotifier updater={updater} reload={reload} />
    </ToastProvider>,
  );
  return { ...view, updater, reload };
}

/**
 * Enter or Space on a focused button: the browser fires a click on it with focus left there.
 * (userEvent waits on a real setTimeout that these fake timers would hold for ever.)
 */
function press(button: HTMLElement) {
  expect(button).toHaveFocus();
  act(() => {
    fireEvent.click(button);
  });
}

const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const heading = () => screen.getByRole('heading', { level: 1, name: 'Book a court' });
const search = () => screen.getByRole('textbox', { name: 'Search' });

describe('Reload keeps focus on the page and says when the reload failed', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('by keyboard: focus goes back to the control it came from, never <body>', () => {
    const { updater } = renderPage();
    search().focus();
    screen.getByRole('button', { name: 'Reload' }).focus();

    press(screen.getByRole('button', { name: 'Reload' }));

    expect(updater.applyUpdate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
    expect(search()).toHaveFocus();
  });

  it('with nowhere to go back to: focus on the page heading', () => {
    renderPage();
    screen.getByRole('button', { name: 'Reload' }).focus();

    press(screen.getByRole('button', { name: 'Reload' }));

    expect(document.activeElement).not.toBe(document.body);
    expect(heading()).toHaveFocus();
  });

  it('inside an open sheet: focus stays in the sheet, never behind it', async () => {
    renderPage({ sheet: true });
    const sheet = screen.getByRole('dialog', { name: 'Invite friends' });
    await wait(300); // the sheet's toast slot is ready, and the toast moves into it
    const reload = within(sheet).getByRole('button', { name: 'Reload' });
    reload.focus();

    press(reload);

    expect(sheet.contains(document.activeElement)).toBe(true);
    expect(heading()).not.toHaveFocus();
  });

  it('says "Reloading…" meanwhile, then that the reload failed if the page is still here', async () => {
    renderPage();
    screen.getByRole('button', { name: 'Reload' }).focus();
    press(screen.getByRole('button', { name: 'Reload' }));

    expect(screen.getByText('Reloading…')).toBeInTheDocument();
    await wait(RELOAD_WAIT_MS - 1);
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();

    await wait(1);

    expect(screen.queryByText('Reloading…')).not.toBeInTheDocument();
    expect(screen.getByText(FAILED)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    // An error: it stays until dismissed, however long it takes to read.
    await wait(60_000);
    expect(screen.getByText(FAILED)).toBeInTheDocument();
  });

  it('the failure is read out, urgently (assertive), once', async () => {
    renderPage();
    const heard = watchReadOuts();
    screen.getByRole('button', { name: 'Reload' }).focus();
    press(screen.getByRole('button', { name: 'Reload' }));
    heard.frame();
    await wait(RELOAD_WAIT_MS);

    expect(heard.count('Reloading…')).toBe(1);
    expect(heard.count(FAILED)).toBe(1);
    expect(screen.getByText(FAILED).closest('[aria-live]')).toHaveAttribute(
      'aria-live',
      'assertive',
    );
    heard.stop();
  });

  it('Try again reloads the page, keeps focus on the page, and says so again if it fails again', async () => {
    const { reload, updater } = renderPage();
    search().focus();
    screen.getByRole('button', { name: 'Reload' }).focus();
    press(screen.getByRole('button', { name: 'Reload' }));
    await wait(RELOAD_WAIT_MS);
    search().focus();
    screen.getByRole('button', { name: 'Try again' }).focus();

    press(screen.getByRole('button', { name: 'Try again' }));

    expect(reload).toHaveBeenCalledTimes(1);
    expect(updater.applyUpdate).toHaveBeenCalledTimes(1);
    expect(search()).toHaveFocus();
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    expect(screen.getByText('Reloading…')).toBeInTheDocument();
    await wait(RELOAD_WAIT_MS);
    expect(screen.getByText(FAILED)).toBeInTheDocument();
    expect(screen.getAllByText(FAILED)).toHaveLength(1);
  });

  it('a tap with the mouse while focus is in a field leaves focus there', async () => {
    renderPage();
    search().focus();

    fireEvent.click(screen.getByRole('button', { name: 'Reload' })); // Safari: no focus on click

    expect(search()).toHaveFocus();
    await wait(RELOAD_WAIT_MS);
    expect(screen.getByText(FAILED)).toBeInTheDocument();
    expect(search()).toHaveFocus(); // the message does not take focus either
  });

  it('a page that does reload says nothing more (the wait ends with it)', () => {
    const { unmount } = renderPage();
    screen.getByRole('button', { name: 'Reload' }).focus();
    press(screen.getByRole('button', { name: 'Reload' }));

    unmount(); // the page goes away

    expect(vi.getTimerCount()).toBe(0);
  });

  it('Dismiss on "Reloading…" does not stop the failure being said', async () => {
    renderPage();
    screen.getByRole('button', { name: 'Reload' }).focus();
    press(screen.getByRole('button', { name: 'Reload' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    expect(screen.queryByText('Reloading…')).not.toBeInTheDocument();

    await wait(RELOAD_WAIT_MS);

    expect(screen.getByText(FAILED)).toBeInTheDocument();
  });
});
