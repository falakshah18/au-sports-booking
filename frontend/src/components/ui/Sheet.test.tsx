import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Sheet, type SheetProps } from './Sheet';
import { homeIndicatorSpaceBelow } from './sheetLayout.testUtils';
import { SurfaceContext, type Surface } from './surface';

function renderSheet(props: Partial<SheetProps> = {}, surface?: Surface) {
  const onClose = vi.fn();
  const sheet = (
    <Sheet open onClose={onClose} title="Add staff member" {...props}>
      {props.children ?? <p>Body</p>}
    </Sheet>
  );
  render(
    surface ? <SurfaceContext.Provider value={surface}>{sheet}</SurfaceContext.Provider> : sheet,
  );
  return { onClose, dialog: screen.getByRole(props.role ?? 'dialog') };
}

describe('Sheet: which look', () => {
  it('outside any panel it is the default sheet: bold title, an icon Close button', () => {
    const { dialog } = renderSheet();
    const title = within(dialog).getByRole('heading', { level: 2, name: 'Add staff member' });
    expect(title).toHaveClass('font-bold');
    expect(title).not.toHaveClass('font-display');
    expect(dialog).toHaveClass('bg-white');
    expect(dialog).not.toHaveClass('bg-paper');
  });

  it('inside a native panel (staff and student shells) it takes the native look by itself', () => {
    const { dialog } = renderSheet({}, 'native');
    const title = within(dialog).getByRole('heading', { level: 2, name: 'Add staff member' });
    expect(title).toHaveClass('font-display', 'font-normal', 'text-ink');
    expect(title.className).not.toMatch(/text-au-red/);
    expect(dialog).toHaveClass('bg-paper');
    // A worded Close button, not an icon alone.
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveTextContent('Close');
  });

  it("the sheet's own variant wins over the panel's", () => {
    const { dialog } = renderSheet({ variant: 'default' }, 'native');
    expect(within(dialog).getByRole('heading', { level: 2 })).toHaveClass('font-bold');
  });

  it('variant="native" works outside a panel too', () => {
    const { dialog } = renderSheet({ variant: 'native' });
    expect(within(dialog).getByRole('heading', { level: 2 })).toHaveClass('font-display');
  });

  it('the native sheet has no AU Red top rule (paper ground, 6px corners inside)', () => {
    const { dialog } = renderSheet({}, 'native');
    expect(dialog.className).not.toMatch(/border-t-au-red|border-au-red/);
    expect(dialog).toHaveClass('[--radius-au:6px]');
  });
});

describe('Sheet: native extras', () => {
  it('shows the eyebrow, the media and the title mark', () => {
    const { dialog } = renderSheet(
      {
        eyebrow: 'Check and confirm',
        media: <img src="/court.webp" alt="Badminton Court 2" />,
        titleMark: <span data-testid="mark" />,
      },
      'native',
    );
    expect(within(dialog).getByText('Check and confirm')).toBeInTheDocument();
    expect(within(dialog).getByRole('img', { name: 'Badminton Court 2' })).toBeInTheDocument();
    expect(within(dialog).getByTestId('mark')).toBeInTheDocument();
  });

  it('names the Close button as asked', () => {
    renderSheet({ closeLabel: 'Close roster' }, 'native');
    expect(screen.getByRole('button', { name: 'Close roster' })).toBeInTheDocument();
  });

  it('can hide the Close button', () => {
    renderSheet({ hideCloseButton: true }, 'native');
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
  });
});

describe('Sheet: behaviour (both looks)', () => {
  it.each<Surface>(['default', 'native'])(
    '%s: is a modal dialog named by its title and described by its description',
    (surface) => {
      const { dialog } = renderSheet({ description: 'They get an email.' }, surface);
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(dialog).toHaveAccessibleName('Add staff member');
      expect(dialog).toHaveAccessibleDescription('They get an email.');
    },
  );

  it.each<Surface>(['default', 'native'])('%s: Escape and Close call onClose', async (surface) => {
    const user = userEvent.setup();
    const { onClose } = renderSheet({}, surface);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('role="alertdialog" for confirmations', () => {
    const { dialog } = renderSheet({ role: 'alertdialog' }, 'native');
    expect(dialog).toHaveAttribute('role', 'alertdialog');
  });

  it('renders the footer actions', () => {
    renderSheet({ footer: <button type="button">Add as Admin</button> }, 'native');
    expect(screen.getByRole('button', { name: 'Add as Admin' })).toBeInTheDocument();
  });

  it('renders nothing while closed', () => {
    render(
      <Sheet open={false} onClose={() => {}} title="Hidden">
        Body
      </Sheet>,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a sheet opened over a sheet: Escape closes only the top one, focus goes back', async () => {
    const user = userEvent.setup();
    function Nested({ children }: { children?: ReactNode }) {
      const [inner, setInner] = useState(false);
      const [outer, setOuter] = useState(true);
      return (
        <SurfaceContext.Provider value="native">
          <Sheet open={outer} onClose={() => setOuter(false)} title="Booking">
            <button type="button" onClick={() => setInner(true)}>
              Zoom
            </button>
            {children}
            <Sheet open={inner} onClose={() => setInner(false)} title="ID card">
              <p>Card</p>
            </Sheet>
          </Sheet>
        </SurfaceContext.Provider>
      );
    }
    render(<Nested />);
    const zoom = screen.getByRole('button', { name: 'Zoom' });
    await user.click(zoom);
    expect(screen.getByRole('dialog', { name: 'ID card' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'ID card' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Booking' })).toBeInTheDocument();
    expect(zoom).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Booking' })).not.toBeInTheDocument();
  });

  it('keeps a hostile title as text', () => {
    renderSheet({ title: '<img src=x onerror=alert(1)>' }, 'native');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      '<img src=x onerror=alert(1)>',
    );
    expect(document.querySelector('img')).toBeNull();
  });
});

/*
 * Raters, 22 Dec 2026 (student panel, all five lenses). On an iPhone held sideways (814 x 380) the
 * booking sheet was capped at 350 px with only the details list scrolling (16 px tall), so the
 * Book button could not be reached; the Invite sheet's scroll area could not be scrolled with the
 * keyboard (axe "scrollable-region-focusable"); the Undo toast drew over the sheet's buttons; and
 * Android's Back button left the page instead of closing the sheet.
 */
describe('Sheet: short screens (the whole body scrolls, the footer stays)', () => {
  it.each<Surface>(['default', 'native'])(
    '%s: media, title and content sit in one scroll area; the footer is outside it',
    (surface) => {
      const { dialog } = renderSheet(
        {
          media: <img src="/court.webp" alt="Court 3 of the badminton hall" />,
          footer: <button type="button">Book it</button>,
          children: <p>Details</p>,
        },
        surface,
      );
      const body = dialog.querySelector<HTMLElement>('[data-sheet-body]')!;
      expect(body).toHaveClass('overflow-y-auto', 'min-h-0', 'flex-1');
      expect(within(body).getByText('Details')).toBeInTheDocument();
      if (surface === 'native') {
        expect(
          within(body).getByRole('img', { name: 'Court 3 of the badminton hall' }),
        ).toBeInTheDocument();
        expect(within(body).getByRole('heading', { level: 2 })).toBeInTheDocument();
      }
      const footer = dialog.querySelector<HTMLElement>('[data-sheet-footer]')!;
      expect(footer).toHaveClass('shrink-0');
      expect(body.contains(footer)).toBe(false);
      expect(within(footer).getByRole('button', { name: 'Book it' })).toBeInTheDocument();
    },
  );

  it('the panel never grows past the screen (dynamic viewport units on phones and desktop)', () => {
    const { dialog } = renderSheet({}, 'native');
    expect(dialog.className).toMatch(/max-h-\[92dvh\]/);
    expect(dialog.className).toMatch(/md:max-h-\[calc\(100dvh-3rem\)\]/);
  });

  it('the scroll area is a named region that keyboard users can scroll (tabindex 0)', () => {
    const { dialog } = renderSheet({ children: <p>Long text</p> }, 'native');
    const body = dialog.querySelector<HTMLElement>('[data-sheet-body]')!;
    expect(body).toHaveAttribute('role', 'region');
    expect(body).toHaveAccessibleName('Add staff member');
    expect(body).toHaveAttribute('tabindex', '0');
  });

  it('the media can be hidden on short screens', () => {
    const { dialog } = renderSheet(
      { media: <img src="/court.webp" alt="Court 3 of the badminton hall" /> },
      'native',
    );
    const media = within(dialog).getByRole('img', {
      name: 'Court 3 of the badminton hall',
    }).parentElement!;
    expect(media.className).toMatch(/\[@media\(max-height:500px\)\]:hidden/);
  });

  it('keeps clear of the notch and the home indicator (iPhone held sideways)', () => {
    const { dialog } = renderSheet({}, 'native');
    // The layer that places the panel: insets on both sides, and at least 1.5rem from md up.
    const layer = dialog.parentElement!;
    expect(layer.className).toMatch(/pl-\[env\(safe-area-inset-left\)\]/);
    expect(layer.className).toMatch(/pr-\[env\(safe-area-inset-right\)\]/);
    expect(layer.className).toMatch(/md:pl-\[max\(1\.5rem,env\(safe-area-inset-left\)\)\]/);
    expect(layer.className).toMatch(/md:pr-\[max\(1\.5rem,env\(safe-area-inset-right\)\)\]/);
    expect(layer.className).toMatch(/md:pb-\[max\(1\.5rem,env\(safe-area-inset-bottom\)\)\]/);
  });

  it('a sheet without a footer keeps its last line above the home indicator', () => {
    const { dialog } = renderSheet({ footer: undefined }, 'native');
    const body = dialog.querySelector<HTMLElement>('[data-sheet-body]')!;
    expect(homeIndicatorSpaceBelow(body, dialog)).toBe(true);
  });

  it('with a footer, the footer (not the body) takes the home-indicator space', () => {
    const { dialog } = renderSheet({ footer: <button type="button">Book</button> }, 'native');
    const body = dialog.querySelector<HTMLElement>('[data-sheet-body]')!;
    expect(body.className).not.toMatch(/safe-area-inset-bottom/);
    const footer = dialog.querySelector<HTMLElement>('[data-sheet-footer]')!;
    expect(footer.className).toMatch(/env\(safe-area-inset-bottom\)/);
  });
});

/*
 * Review of #354, round 4 (shared-r3-3): in a sheet with no footer (the Today roster below
 * 1280px, Edit block, the ID zoom), a toast sat flush against the bottom of the screen, so on an
 * iPhone the home indicator drew over it and over half of its Dismiss button.
 */
describe('Sheet: a toast in a sheet without a footer stays clear of the home indicator', () => {
  async function showToastIn(footer: ReactNode) {
    const { ToastProvider } = await import('./toast/ToastProvider');
    const { useToast } = await import('./toast/useToast');
    const { REGION_READY_MS } = await import('./toast/toastHost');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let show: () => void = () => undefined;
    function Page() {
      const toast = useToast();
      show = () => void toast.show({ message: 'Booking cancelled. Diya will get an email.' });
      return (
        <Sheet open onClose={() => undefined} title="Court 1, 5 PM" footer={footer}>
          <p>Roster</p>
        </Sheet>
      );
    }
    render(
      <SurfaceContext.Provider value="native">
        <ToastProvider>
          <Page />
        </ToastProvider>
      </SurfaceContext.Provider>,
    );
    act(() => {
      vi.advanceTimersByTime(REGION_READY_MS + 50);
    });
    act(() => show());
    act(() => {
      vi.advanceTimersByTime(REGION_READY_MS + 50);
    });
    vi.useRealTimers();
    const dialog = screen.getByRole('dialog', { name: 'Court 1, 5 PM' });
    const message = within(dialog).getByText('Booking cancelled. Diya will get an email.');
    return { dialog, message };
  }

  it('no footer (the Today roster): space for the home indicator below the toast', async () => {
    const { dialog, message } = await showToastIn(undefined);
    expect(message.closest('[data-toast-slot]')).not.toBeNull();
    expect(homeIndicatorSpaceBelow(message, dialog)).toBe(true);
    expect(within(dialog).getByRole('button', { name: 'Dismiss message' })).toBeInTheDocument();
  });

  it('no footer: the space is not taken twice (no empty band between the roster and the toast)', async () => {
    const { dialog } = await showToastIn(undefined);
    const body = dialog.querySelector<HTMLElement>('[data-sheet-body]')!;
    expect(body.className).not.toMatch(/safe-area-inset-bottom/);
  });

  it('a gap below the toast even where there is no home indicator (inset 0)', async () => {
    const { dialog } = await showToastIn(undefined);
    const slot = dialog.querySelector<HTMLElement>('[data-toast-slot]')!;
    expect(slot.className).toMatch(/(^|\s)pb-2(\s|$)/);
  });

  it('with a footer: the footer still takes the space, below the toast (unchanged)', async () => {
    const { dialog, message } = await showToastIn(<button type="button">Save</button>);
    const footer = dialog.querySelector<HTMLElement>('[data-sheet-footer]')!;
    expect(message.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(homeIndicatorSpaceBelow(message, dialog)).toBe(true);
    const slot = dialog.querySelector<HTMLElement>('[data-toast-slot]')!;
    expect(slot.className).not.toMatch(/(^|\s)pb-/);
  });
});

describe('Sheet: toasts go inside the open sheet, above its footer', () => {
  it('a toast shown while the sheet is open renders in the sheet, never over its buttons', async () => {
    const { ToastProvider } = await import('./toast/ToastProvider');
    const { useToast } = await import('./toast/useToast');
    function Page() {
      const toast = useToast();
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => toast.show({ message: 'Booked. Undo' })}>
            Toast
          </button>
          <Sheet
            open={open}
            onClose={() => setOpen(false)}
            title="Invite friends"
            footer={<button type="button">Save image</button>}
          >
            <p>Card</p>
          </Sheet>
        </>
      );
    }
    render(
      <ToastProvider>
        <Page />
      </ToastProvider>,
    );
    const user = userEvent.setup();
    const dialog = screen.getByRole('dialog', { name: 'Invite friends' });
    // The page button sits behind the modal; fire it directly.
    screen.getByRole('button', { name: 'Toast' }).click();
    const message = await within(dialog).findByText('Booked. Undo');
    const footer = dialog.querySelector('[data-sheet-footer]')!;
    // In the dialog, before the footer, not fixed over it.
    expect(message.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(message.closest('[data-toast-slot]')).not.toBeNull();
    // Closing the sheet puts the toast back at the bottom of the screen.
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Booked. Undo').closest('.fixed')).not.toBeNull();
  });
});

describe('Sheet: the Back button closes it (closeOnBack)', () => {
  it('opening adds one history entry; Back closes the sheet and stays on the page', async () => {
    const before = window.history.length;
    const { onClose } = renderSheet({ closeOnBack: true }, 'native');
    expect(window.history.length).toBe(before + 1);
    window.history.back();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('closing it another way takes the entry off again, so Back is not needed twice', async () => {
    function Page() {
      const [open, setOpen] = useState(true);
      return <Sheet open={open} onClose={() => setOpen(false)} title="Book" closeOnBack />;
    }
    const back = vi.spyOn(window.history, 'back');
    render(<Page />);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await vi.waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    back.mockRestore();
  });

  it('without closeOnBack nothing is pushed (staff sheets keep their behaviour)', () => {
    const push = vi.spyOn(window.history, 'pushState');
    renderSheet({}, 'native');
    expect(push).not.toHaveBeenCalled();
    push.mockRestore();
  });
});
