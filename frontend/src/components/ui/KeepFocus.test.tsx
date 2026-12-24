import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { KeepFocus } from './KeepFocus';

/*
 * Review of #354, rounds 3 and 4: a banner that went away (its own Dismiss, or a refetch that made
 * it unnecessary) took keyboard focus with it to <body>.
 */
function Page() {
  const heading = useRef<HTMLHeadingElement>(null);
  const [shown, setShown] = useState(true);
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>
        Booking rules
      </h1>
      {shown ? (
        <KeepFocus focusTarget={() => heading.current}>
          <p>Your unsaved changes are back</p>
          <button onClick={() => setShown(false)}>Dismiss</button>
        </KeepFocus>
      ) : null}
      <button onClick={() => setShown(false)}>Hide from elsewhere</button>
      <textarea aria-label="Notes" />
    </>
  );
}

describe('KeepFocus', () => {
  it('its own button removes it: focus moves to the heading, not <body>', async () => {
    render(<Page />);
    const user = userEvent.setup();
    screen.getByRole('button', { name: 'Dismiss' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('heading')).toHaveFocus());
  });

  it('removed while focus is inside it for another reason: focus moves to the heading', async () => {
    const { rerender } = render(<Page />);
    screen.getByRole('button', { name: 'Dismiss' }).focus();
    // Something else (a refetch) takes it away: here, a click handled while focus stays inside.
    screen.getByRole('button', { name: 'Hide from elsewhere' }).click();
    rerender(<Page />);
    await waitFor(() => expect(screen.getByRole('heading')).toHaveFocus());
  });

  it('focus somewhere else stays there', async () => {
    render(<Page />);
    const user = userEvent.setup();
    const notes = screen.getByRole('textbox', { name: 'Notes' });
    notes.focus();
    await user.click(screen.getByRole('button', { name: 'Hide from elsewhere' }));
    await user.click(notes);
    expect(screen.queryByText('Your unsaved changes are back')).not.toBeInTheDocument();
    expect(notes).toHaveFocus();
  });
});
