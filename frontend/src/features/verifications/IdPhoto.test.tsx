import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { IdPhoto, IdThumb, IdZoomSheet } from './IdPhoto';
import { PHOTO_ERROR_TEXT } from './photos';

function renderPhoto(overrides: Partial<Parameters<typeof IdPhoto>[0]> = {}) {
  const onZoom = vi.fn();
  render(
    <IdPhoto
      userId="u1"
      name="Riya Shah"
      side="front"
      zoomHint="Zoom"
      onZoom={onZoom}
      {...overrides}
    />,
  );
  return { onZoom };
}

describe('IdPhoto', () => {
  it('shows alt text, then an error with a retry that busts the cache', async () => {
    renderPhoto({ zoomHint: 'Click to zoom' });
    const image = screen.getByAltText("Front of Riya Shah's ID card");
    expect(image.getAttribute('src')).toMatch(/\/admin\/users\/u1\/id-card\/front$/);

    fireEvent.error(image);
    expect(screen.getByText(PHOTO_ERROR_TEXT)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    const retried = screen.getByAltText("Front of Riya Shah's ID card");
    expect(retried.getAttribute('src')).toMatch(/\/id-card\/front\?retry=1$/);
  });

  it('draws a portrait frame the shape of the card (54 x 85.6 mm) until the photo loads', () => {
    renderPhoto();
    const frame = screen.getByRole('figure').firstElementChild;
    expect(frame).toHaveClass('aspect-[54/85.6]', 'overflow-hidden');
    expect(screen.getByAltText("Front of Riya Shah's ID card")).toHaveClass('object-contain');
  });

  it('has a small "Zoom" button naming the side and the student for screen readers', async () => {
    const { onZoom } = renderPhoto({ side: 'back' });
    const zoom = screen.getByRole('button', { name: "Zoom: Back of Riya Shah's ID card" });
    expect(zoom).toHaveTextContent(/^Zoom/);
    expect(zoom).toHaveAttribute('type', 'button');
    await userEvent.click(zoom);
    expect(onZoom).toHaveBeenCalledTimes(1);
  });

  it('a click on the photo itself does not zoom: only the button does', async () => {
    const { onZoom } = renderPhoto();
    await userEvent.click(screen.getByAltText("Front of Riya Shah's ID card"));
    expect(onZoom).not.toHaveBeenCalled();
  });

  it('Try again reloads the photo without opening the zoom view', async () => {
    const { onZoom } = renderPhoto();
    fireEvent.error(screen.getByAltText("Front of Riya Shah's ID card"));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onZoom).not.toHaveBeenCalled();
  });

  it('shows a loading skeleton until the photo loads', () => {
    renderPhoto();
    const frame = screen.getByRole('figure').firstElementChild as HTMLElement;
    expect(frame.querySelector('.animate-pulse')).not.toBeNull();
    fireEvent.load(screen.getByAltText("Front of Riya Shah's ID card"));
    expect(frame.querySelector('.animate-pulse')).toBeNull();
  });

  it('captions the side, or not when caption is off', () => {
    const { unmount } = render(
      <IdPhoto userId="u1" name="Riya Shah" side="back" zoomHint="Zoom" onZoom={() => {}} />,
    );
    expect(screen.getByText('Back of ID card')).toBeInTheDocument();
    unmount();
    renderPhoto({ caption: false });
    expect(screen.queryByText('Front of ID card')).not.toBeInTheDocument();
  });

  it('keeps a hostile name as text in the alt and the button name', () => {
    const name = '<img src=x onerror=alert(1)>';
    renderPhoto({ name });
    expect(screen.getByAltText(`Front of ${name}'s ID card`)).toBeInTheDocument();
    expect(document.querySelectorAll('img')).toHaveLength(1);
  });
});

describe('IdZoomSheet', () => {
  it('opens on the side asked for, switches sides and zooms to twice the width', async () => {
    const user = userEvent.setup();
    render(
      <IdZoomSheet
        userId="u1"
        name="Riya Shah"
        detail="riya.shah@ahduni.edu.in"
        initialSide="back"
        onClose={() => {}}
      />,
    );
    const sheet = screen.getByRole('dialog', { name: "Riya Shah's ID card" });
    expect(sheet).toHaveAccessibleDescription('riya.shah@ahduni.edu.in');
    expect(within(sheet).getByRole('radio', { name: 'Back' })).toBeChecked();
    expect(within(sheet).getByAltText("Back of Riya Shah's ID card")).toHaveClass('w-full');

    await user.click(within(sheet).getByRole('button', { name: 'Zoom in' }));
    expect(within(sheet).getByAltText("Back of Riya Shah's ID card")).toHaveClass('w-[200%]');
    await user.click(within(sheet).getByRole('button', { name: 'Fit to screen' }));
    expect(within(sheet).getByAltText("Back of Riya Shah's ID card")).toHaveClass('w-full');

    await user.click(within(sheet).getByRole('radio', { name: 'Front' }));
    expect(within(sheet).getByAltText("Front of Riya Shah's ID card")).toBeInTheDocument();
    expect(within(sheet).queryByAltText("Back of Riya Shah's ID card")).not.toBeInTheDocument();
  });

  it('closes on Escape and on Close', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<IdZoomSheet userId="u1" name="Riya Shah" initialSide="front" onClose={onClose} />);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('IdThumb', () => {
  it('is a small portrait thumbnail of the front, decorative (empty alt)', () => {
    const { container } = render(<IdThumb userId="u1" />);
    const box = container.firstElementChild;
    expect(box).toHaveClass('h-14', 'w-9');
    const image = container.querySelector('img');
    expect(image).toHaveAttribute('alt', '');
    expect(image?.getAttribute('src')).toMatch(/\/admin\/users\/u1\/id-card\/front$/);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('falls back to an ID card icon when the photo cannot load', () => {
    const { container } = render(<IdThumb userId="u1" />);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
  });
});

/* Raters 22 Dec 2026: landscape photos in portrait frames wasted ~60%; Zoom was 36 px tall. */
describe('IdPhoto — the frame follows the photo', () => {
  function loadAs(image: HTMLElement, width: number, height: number) {
    Object.defineProperty(image, 'naturalWidth', { value: width, configurable: true });
    Object.defineProperty(image, 'naturalHeight', { value: height, configurable: true });
    fireEvent.load(image);
  }

  it('a landscape photo gets a landscape frame; a portrait one keeps the card shape', () => {
    renderPhoto();
    const frame = screen.getByRole('figure').firstElementChild!;
    loadAs(screen.getByAltText("Front of Riya Shah's ID card"), 640, 400);
    expect(frame).toHaveClass('aspect-[85.6/54]');
    expect(frame).not.toHaveClass('aspect-[54/85.6]');
  });

  it('a portrait photo keeps the portrait card frame', () => {
    renderPhoto();
    const frame = screen.getByRole('figure').firstElementChild!;
    loadAs(screen.getByAltText("Front of Riya Shah's ID card"), 400, 640);
    expect(frame).toHaveClass('aspect-[54/85.6]');
  });

  it('Zoom is a 44 px touch target', () => {
    renderPhoto();
    expect(screen.getByRole('button', { name: /^Zoom/ })).toHaveClass('min-h-11');
  });

  it('the thumbnail shows the whole card (contain), not a cropped strip', () => {
    render(<IdThumb userId="u1" />);
    expect(document.querySelector('img')).toHaveClass('object-contain');
  });
});
