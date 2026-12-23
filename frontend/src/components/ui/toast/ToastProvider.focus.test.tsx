import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { Sheet } from '../Sheet';
import type { ToastApi } from './toastContext';
import { ToastProvider } from './ToastProvider';
import { useToast } from './useToast';

/*
 * Review of #354, round 3: a control that removes itself must not drop keyboard focus to <body>
 * (and never send it behind an open sheet). The toast's "Dismiss message" button removes its own
 * toast. It now puts focus back where it came from, else on the sheet the toast is in, else on the
 * page heading, and only when focus was on the toast (or already lost). A toast's action (Undo,
 * Reload) is left to its owner, which moves focus itself (BookPage, ReviewPanel).
 */

let api: ToastApi;
let setOpen: (open: boolean) => void;

function Page() {
  const toast = useToast();
  const [open, setSheetOpen] = useState(false);
  useEffect(() => {
    api = toast;
    setOpen = setSheetOpen;
  }, [toast]);
  return (
    <main id="main">
      <h1>Book a court</h1>
      <button type="button">Before</button>
      <label>
        Search <input />
      </label>
      <Sheet open={open} onClose={() => setSheetOpen(false)} title="Invite friends">
        <button type="button">Copy message</button>
      </Sheet>
    </main>
  );
}

function renderPage() {
  render(
    <ToastProvider>
      <Page />
    </ToastProvider>,
  );
  return userEvent.setup();
}

const show = (message = 'Message copied') => act(() => void api.show({ message }));
const dismissButton = () => screen.getByRole('button', { name: 'Dismiss message' });

describe('Dismiss on a toast keeps keyboard focus on the page', () => {
  it('puts focus back on the control it came from', async () => {
    const user = renderPage();
    show();
    screen.getByRole('button', { name: 'Before' }).focus();
    await user.tab(); // Search
    await user.tab(); // the toast's Dismiss (the toasts come after the page)
    expect(dismissButton()).toHaveFocus();

    await user.keyboard('{Enter}');

    expect(screen.queryByText('Message copied')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search' })).toHaveFocus();
  });

  it('with nowhere to go back to, puts focus on the page heading, never <body>', async () => {
    const user = renderPage();
    show();
    dismissButton().focus(); // straight from <body> (a screen reader's own cursor, say)

    await user.keyboard('{Enter}');

    expect(screen.queryByText('Message copied')).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole('heading', { level: 1, name: 'Book a court' })).toHaveFocus();
  });

  it('when the control it came from is gone, also goes to the page heading', async () => {
    const user = renderPage();
    show();
    const before = screen.getByRole('button', { name: 'Before' });
    before.focus();
    dismissButton().focus();
    before.remove();

    await user.keyboard('{Enter}');

    expect(screen.getByRole('heading', { level: 1, name: 'Book a court' })).toHaveFocus();
  });

  it('inside a sheet, focus stays in the sheet, never behind it', async () => {
    const user = renderPage();
    const behind = screen.getByRole('button', { name: 'Before' });
    act(() => setOpen(true));
    const sheet = screen.getByRole('dialog', { name: 'Invite friends' });
    show();
    const dismiss = await within(sheet).findByRole('button', { name: 'Dismiss message' });
    behind.focus(); // came from behind the sheet (not possible by Tab, but by script)
    dismiss.focus();

    await user.keyboard('{Enter}');

    await waitFor(() => expect(within(sheet).queryByText('Message copied')).toBeNull());
    expect(sheet.contains(document.activeElement)).toBe(true);
    expect(behind).not.toHaveFocus();
  });

  it('inside a sheet, back on the sheet control it came from', async () => {
    const user = renderPage();
    act(() => setOpen(true));
    const sheet = screen.getByRole('dialog', { name: 'Invite friends' });
    show();
    const dismiss = await within(sheet).findByRole('button', { name: 'Dismiss message' });
    const copy = within(sheet).getByRole('button', { name: 'Copy message' });
    copy.focus();
    dismiss.focus();

    await user.keyboard('{Enter}');

    expect(copy).toHaveFocus();
  });

  it('a mouse click on Dismiss while focus is elsewhere leaves focus where it is', () => {
    renderPage();
    show();
    const search = screen.getByRole('textbox', { name: 'Search' });
    search.focus();

    fireEvent.click(dismissButton()); // Safari does not move focus to a clicked button

    expect(screen.queryByText('Message copied')).not.toBeInTheDocument();
    expect(search).toHaveFocus();
  });

  it('with two toasts, dismissing one leaves the other and moves focus off the gone one', async () => {
    const user = renderPage();
    show('First message');
    show('Second message');
    const search = screen.getByRole('textbox', { name: 'Search' });
    search.focus();
    const [firstDismiss] = screen.getAllByRole('button', { name: 'Dismiss message' });
    firstDismiss.focus();

    await user.keyboard('{Enter}');

    expect(screen.queryByText('First message')).not.toBeInTheDocument();
    expect(screen.getByText('Second message')).toBeInTheDocument();
    expect(search).toHaveFocus();
  });
});
