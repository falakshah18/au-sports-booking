import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IdPhotoTile } from './IdPhotoTile';

const createObjectURL = vi.fn(() => 'blob:thumb');
const revokeObjectURL = vi.fn();

beforeEach(() => {
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
});

const base = { side: 'front' as const, processing: false, onSelectFile: () => {} };

/** What the browser does when a file is chosen in the picker. */
const pick = (input: HTMLElement) =>
  fireEvent.change(input, {
    target: { files: [new File(['a'], 'f.jpg', { type: 'image/jpeg' })] },
  });

describe('IdPhotoTile', () => {
  it.each(['front', 'back'] as const)(
    'names the empty %s slot with its visible words first (WCAG 2.5.3)',
    (side) => {
      render(<IdPhotoTile {...base} side={side} photo={undefined} />);
      const slot = screen.getByRole('button', { name: `Add ${side} side of your ID card` });
      expect(slot).not.toHaveAttribute('aria-label');
      expect(slot.textContent).toContain(`Add ${side}`);
    },
  );

  it('is empty with a picker that has no capture attribute', () => {
    render(<IdPhotoTile {...base} photo={undefined} />);
    expect(
      screen.getByRole('button', { name: 'Add front side of your ID card' }),
    ).toBeInTheDocument();
    const input = screen.getByLabelText('Front photo of your ID card');
    expect(input).toHaveAttribute('accept', 'image/*,.heic,.heif');
    expect(input).not.toHaveAttribute('capture');
  });

  it.each([
    ['front', 'Add front', 'Front', 'Photo side'],
    ['back', 'Add back', 'Back', 'Barcode side'],
  ] as const)(
    'the empty %s slot is a portrait card with "%s" and its caption',
    (side, cta, word, caption) => {
      render(<IdPhotoTile {...base} side={side} photo={undefined} />);
      const slot = screen.getByRole('button', {
        name: `Add ${side} side of your ID card`,
      });
      expect(slot).toHaveTextContent(cta);
      // The Ahmedabad University card is portrait (CR80, 54 x 85.6 mm).
      expect(slot).toHaveClass('aspect-[54/85.6]');
      // The faint drawing of that side is decorative only.
      expect(slot.querySelector('svg[viewBox="0 0 54 85.6"]')).toHaveAttribute(
        'aria-hidden',
        'true',
      );
      expect(screen.getByText(word)).toBeInTheDocument();
      expect(screen.getByText(caption)).toBeInTheDocument();
    },
  );

  it('hands the picked file over', async () => {
    const onSelectFile = vi.fn();
    render(<IdPhotoTile {...base} photo={undefined} onSelectFile={onSelectFile} />);
    const picked = new File([new Uint8Array(4)], 'a.jpg', { type: 'image/jpeg' });
    await userEvent.upload(screen.getByLabelText('Front photo of your ID card'), picked);
    expect(onSelectFile).toHaveBeenCalledWith(picked);
  });

  it('clears the picker so the same file can be picked again', async () => {
    const onSelectFile = vi.fn();
    render(<IdPhotoTile {...base} photo={undefined} onSelectFile={onSelectFile} />);
    const input = screen.getByLabelText<HTMLInputElement>('Front photo of your ID card');
    const picked = new File([new Uint8Array(4)], 'a.jpg', { type: 'image/jpeg' });
    await userEvent.upload(input, picked);
    expect(input.value).toBe('');
    await userEvent.upload(input, picked);
    expect(onSelectFile).toHaveBeenCalledTimes(2);
  });

  it('opens the picker from the slot', async () => {
    render(<IdPhotoTile {...base} photo={undefined} />);
    const input = screen.getByLabelText('Front photo of your ID card');
    const click = vi.spyOn(input, 'click');
    await userEvent.click(screen.getByRole('button', { name: 'Add front side of your ID card' }));
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('shows the processing state', () => {
    render(<IdPhotoTile {...base} photo={undefined} processing />);
    expect(screen.getByRole('status')).toHaveTextContent('Getting your front photo ready…');
    expect(screen.getByText('Photo side')).toBeInTheDocument();
  });

  it('shows a thumbnail with an "Added" badge and Retake, and revokes it when replaced or unmounted', () => {
    const first = new Blob(['a'], { type: 'image/jpeg' });
    const { rerender, unmount } = render(<IdPhotoTile {...base} photo={first} />);
    expect(screen.getByText('Added')).toBeInTheDocument();
    // 21 Dec 2026: the badge replaces "Front added" and the "easy to read" line.
    expect(screen.queryByText('Front added')).not.toBeInTheDocument();
    expect(screen.queryByText('Check that the text is easy to read')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retake\s*the front photo/ })).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Front of your ID card, as you took it' }),
    ).toHaveAttribute('src', 'blob:thumb');

    rerender(<IdPhotoTile {...base} photo={new Blob(['b'], { type: 'image/jpeg' })} />);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    unmount();
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('falls back to a card icon when the thumbnail cannot be shown', () => {
    const { container } = render(
      <IdPhotoTile {...base} photo={new Blob(['a'], { type: 'image/jpeg' })} />,
    );
    fireEvent.error(screen.getByRole('img', { name: 'Front of your ID card, as you took it' }));
    expect(
      screen.queryByRole('img', { name: 'Front of your ID card, as you took it' }),
    ).not.toBeInTheDocument();
    expect(container.querySelector('svg.lucide-id-card')).not.toBeNull();
    expect(screen.getByText('Added')).toBeInTheDocument();
  });

  it('shows the error line under the card and describes the slot with it', () => {
    const message = "This photo couldn't be read. Take it again, or choose a JPEG or PNG.";
    render(<IdPhotoTile {...base} photo={undefined} error={message} />);
    const line = screen.getByText(message);
    const slot = screen.getByRole('button', { name: 'Add front side of your ID card' });
    expect(slot).toHaveAccessibleDescription(message);
    expect(slot).toHaveClass('border-danger');
    // Under the card and its caption, not inside it.
    expect(slot).not.toContainElement(line);
    expect(slot.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      screen.getByText('Photo side').compareDocumentPosition(line) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('keeps the error with a taken photo and points Retake at it', () => {
    const message = 'Please upload a JPEG, PNG or WebP photo under 5 MB.';
    render(
      <IdPhotoTile {...base} photo={new Blob(['a'], { type: 'image/jpeg' })} error={message} />,
    );
    expect(screen.getByRole('button', { name: /Retake/ })).toHaveAccessibleDescription(message);
    // A refused photo is not "Added" (raters, 22 Dec 2026: green badge and red border together).
    expect(screen.queryByText('Added')).not.toBeInTheDocument();
  });
});

/*
 * Raters, 22 Dec 2026 (a11y, desktop): after picking a photo with the keyboard the button swapped
 * (Add front -> spinner -> Retake), focus fell to <body> and nothing said the photo was added; the
 * two tiles' labels and camera buttons sat at different heights.
 */
describe('IdPhotoTile: keyboard and screen reader', () => {
  function Harness({
    photo,
    processing = false,
    error,
  }: {
    photo?: Blob;
    processing?: boolean;
    error?: string;
  }) {
    return <IdPhotoTile {...base} photo={photo} processing={processing} error={error} />;
  }

  it('one live region stays mounted and says each change', () => {
    const { rerender } = render(<Harness />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('');
    rerender(<Harness processing />);
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toHaveTextContent('Getting your front photo ready…');
    rerender(<Harness photo={new Blob(['a'], { type: 'image/jpeg' })} />);
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toHaveTextContent('Front photo added.');
    rerender(<Harness error="This photo is too small to read." />);
    expect(status).toHaveTextContent('Front photo: This photo is too small to read.');
  });

  it('after a pick from the keyboard, focus lands on the new Retake button, not <body>', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness />);
    const add = screen.getByRole('button', { name: 'Add front side of your ID card' });
    add.focus();
    const input = screen.getByLabelText('Front photo of your ID card');
    vi.spyOn(input, 'click').mockImplementation(() => {});
    await user.keyboard('{Enter}');
    pick(input);
    rerender(<Harness processing />);
    expect(document.activeElement).toBe(document.body);
    rerender(<Harness photo={new Blob(['a'], { type: 'image/jpeg' })} />);
    expect(screen.getByRole('button', { name: /Retake\s*the front photo/ })).toHaveFocus();
  });

  it('a file that could not be read keeps focus on the slot, described by the error', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness />);
    screen.getByRole('button', { name: 'Add front side of your ID card' }).focus();
    const input = screen.getByLabelText('Front photo of your ID card');
    vi.spyOn(input, 'click').mockImplementation(() => {});
    await user.keyboard('{Enter}');
    pick(input);
    rerender(<Harness processing />);
    rerender(<Harness error="This photo couldn't be read." />);
    const slot = screen.getByRole('button', { name: 'Add front side of your ID card' });
    expect(slot).toHaveFocus();
    expect(slot).toHaveAccessibleDescription("This photo couldn't be read.");
  });

  it('does not steal focus from wherever the student went meanwhile', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <Harness />
        <button type="button">Elsewhere</button>
      </>,
    );
    screen.getByRole('button', { name: 'Add front side of your ID card' }).focus();
    const input = screen.getByLabelText('Front photo of your ID card');
    vi.spyOn(input, 'click').mockImplementation(() => {});
    await user.keyboard('{Enter}');
    pick(input);
    rerender(
      <>
        <Harness processing />
        <button type="button">Elsewhere</button>
      </>,
    );
    screen.getByRole('button', { name: 'Elsewhere' }).focus();
    rerender(
      <>
        <Harness photo={new Blob(['a'], { type: 'image/jpeg' })} />
        <button type="button">Elsewhere</button>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
  });

  /*
   * Review of #354: the tile kept a "give focus back" flag from the moment the picker opened, and
   * nothing cleared it when the picker was cancelled; if focus later fell to <body>, the next
   * change (an error on submit, a photo restored) pulled focus back to the tile.
   */
  it('a cancelled picker (the cancel event) never pulls focus back later', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness />);
    const input = screen.getByLabelText('Front photo of your ID card');
    vi.spyOn(input, 'click').mockImplementation(() => {});
    screen.getByRole('button', { name: 'Add front side of your ID card' }).focus();
    await user.keyboard('{Enter}');
    fireEvent(input, new Event('cancel', { bubbles: true }));
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);

    rerender(<Harness error="Add the front of your ID card." />);
    expect(document.activeElement).toBe(document.body);
    rerender(<Harness photo={new Blob(['a'], { type: 'image/jpeg' })} />);
    expect(document.activeElement).toBe(document.body);
  });

  it('a picker closed with no file and no cancel event (older browsers) never pulls focus later', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness />);
    vi.spyOn(screen.getByLabelText('Front photo of your ID card'), 'click').mockImplementation(
      () => {},
    );
    screen.getByRole('button', { name: 'Add front side of your ID card' }).focus();
    await user.keyboard('{Enter}');
    // The picker closes: the window gets focus back, no file arrives.
    fireEvent.focus(window);
    (document.activeElement as HTMLElement).blur();

    rerender(<Harness error="Add the front of your ID card." />);
    expect(document.activeElement).toBe(document.body);
  });

  it('after a cancel, picking a file the next time still brings focus to Retake', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Harness />);
    const input = screen.getByLabelText('Front photo of your ID card');
    vi.spyOn(input, 'click').mockImplementation(() => {});
    const add = screen.getByRole('button', { name: 'Add front side of your ID card' });
    add.focus();
    await user.keyboard('{Enter}');
    fireEvent(input, new Event('cancel', { bubbles: true }));
    add.focus();
    await user.keyboard('{Enter}');
    pick(input);
    rerender(<Harness processing />);
    expect(document.activeElement).toBe(document.body);
    rerender(<Harness photo={new Blob(['a'], { type: 'image/jpeg' })} />);
    expect(screen.getByRole('button', { name: /Retake\s*the front photo/ })).toHaveFocus();
  });

  it('a file that arrives without the picker (dropped, or a test upload) moves focus only from <body>', () => {
    const { rerender } = render(
      <>
        <Harness />
        <button type="button">Elsewhere</button>
      </>,
    );
    screen.getByRole('button', { name: 'Elsewhere' }).focus();
    fireEvent.change(screen.getByLabelText('Front photo of your ID card'), {
      target: { files: [new File(['a'], 'f.jpg', { type: 'image/jpeg' })] },
    });
    rerender(
      <>
        <Harness photo={new Blob(['a'], { type: 'image/jpeg' })} />
        <button type="button">Elsewhere</button>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
  });

  it('the cancel listener is removed when the tile goes away', () => {
    const remove = vi.spyOn(HTMLInputElement.prototype, 'removeEventListener');
    const { unmount } = render(<Harness />);
    unmount();
    expect(remove).toHaveBeenCalledWith('cancel', expect.any(Function));
  });

  it('both caption rows are 44px and the camera button sits at the same place on both sides', () => {
    const { container } = render(
      <>
        <IdPhotoTile {...base} side="front" photo={new Blob(['a'], { type: 'image/jpeg' })} />
        <IdPhotoTile {...base} side="back" photo={undefined} />
      </>,
    );
    const rows = [...container.querySelectorAll('p:not([role="status"])')].filter((p) =>
      /^(Front|Back)/.test(p.textContent ?? ''),
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toHaveClass('min-h-11', 'items-center');
    const back = screen.getByRole('button', { name: 'Add back side of your ID card' });
    expect(back.querySelector('.bottom-\\[6\\%\\]')).not.toBeNull();
  });
});
