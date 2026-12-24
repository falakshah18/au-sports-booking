import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { IdPhoto } from './IdPhoto';
import { PHOTO_ERROR_TEXT } from './photos';

/*
 * Review of #354, round 3: the photo's "Try again" goes away as soon as it is pressed (the photo
 * loads in its place), which dropped keyboard focus to <body>; a retry that failed again showed
 * the same words, so nothing said it had failed again.
 */
const ALT = "Front of Riya Shah's ID card";

function renderPhoto() {
  render(
    <>
      <IdPhoto userId="u1" name="Riya Shah" side="front" zoomHint="Zoom" onZoom={() => {}} />
      <input aria-label="Elsewhere" />
    </>,
  );
}

describe('the ID photo "Try again"', () => {
  it('focus moves to the photo it reloads, and stays there when it loads', async () => {
    const user = userEvent.setup();
    renderPhoto();
    fireEvent.error(screen.getByAltText(ALT));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const photo = screen.getByAltText(ALT);
    expect(photo).toHaveFocus();
    fireEvent.load(photo);
    expect(photo).toHaveFocus();
  });

  it('fails again: says so, and focus goes back to "Try again"', async () => {
    const user = userEvent.setup();
    renderPhoto();
    fireEvent.error(screen.getByAltText(ALT));
    expect(screen.getByRole('alert')).toHaveTextContent(PHOTO_ERROR_TEXT);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    fireEvent.error(screen.getByAltText(ALT));
    expect(screen.getByRole('alert')).toHaveTextContent("The photo still couldn't load.");
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
  });

  it('never takes focus back once the user has moved on', async () => {
    const user = userEvent.setup();
    renderPhoto();
    fireEvent.error(screen.getByAltText(ALT));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const elsewhere = screen.getByRole('textbox', { name: 'Elsewhere' });
    act(() => elsewhere.focus());
    fireEvent.error(screen.getByAltText(ALT));
    expect(elsewhere).toHaveFocus();
  });

  it('a photo that fails on its own (no retry) takes no focus', () => {
    renderPhoto();
    fireEvent.error(screen.getByAltText(ALT));
    expect(document.body).toHaveFocus();
  });

  it('the reloaded photo draws its focus ring inside the frame, which clips anything outside (round 4)', async () => {
    const user = userEvent.setup();
    renderPhoto();
    fireEvent.error(screen.getByAltText(ALT));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const photo = screen.getByAltText(ALT);
    expect(photo).toHaveFocus();
    expect(photo.parentElement).toHaveClass('overflow-hidden');
    // The global ring sits 2 px outside an element; this one is drawn 3 px inside its edge.
    expect(photo).toHaveClass('focus-visible:outline-offset-[-3px]');
  });
});
