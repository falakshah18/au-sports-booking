import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Sheet, type SheetProps } from './Sheet';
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
