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
    expect(screen.getByRole('status')).toHaveTextContent('Getting your photo ready…');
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
  });
});
