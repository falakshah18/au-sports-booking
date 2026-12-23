import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { RetryButton } from './StaffLayoutRetryButton';

/*
 * "Try again" on the staff pages' load-error and "Couldn't refresh" notices (review of #354,
 * round 3): the button goes away with its notice when the retry works, which dropped keyboard
 * focus to <body>; a retry that failed again changed nothing on screen and said nothing.
 */
function Page({
  retry,
  target = false,
}: {
  retry: () => Promise<{ isError: boolean }>;
  target?: boolean;
}) {
  const [failed, setFailed] = useState(true);
  return (
    <main id="main">
      <h1>Blocks</h1>
      <input aria-label="Elsewhere" />
      {target && (
        <h2 id="section" tabIndex={-1}>
          Coming up
        </h2>
      )}
      {failed ? (
        <div role="region" aria-label="Notice">
          <RetryButton
            onRetry={async () => {
              const result = await retry();
              if (!result.isError) setFailed(false);
              return result;
            }}
            focusTarget={target ? () => document.getElementById('section') : undefined}
          />
          <button type="button" onClick={() => setFailed(false)}>
            Hide (a background refresh worked)
          </button>
        </div>
      ) : (
        <p>The blocks</p>
      )}
    </main>
  );
}

describe('RetryButton', () => {
  it('moves focus to the page heading when the retry works and the notice goes', async () => {
    const user = userEvent.setup();
    render(<Page retry={() => Promise.resolve({ isError: false })} />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Blocks' })).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'Blocks' })).toHaveAttribute('tabindex', '-1');
  });

  it('or to the content it refreshed, when the page names it', async () => {
    const user = userEvent.setup();
    render(<Page target retry={() => Promise.resolve({ isError: false })} />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Coming up' })).toHaveFocus());
  });

  it('a retry that fails again says so, and keeps focus on the button', async () => {
    const user = userEvent.setup();
    render(<Page retry={() => Promise.resolve({ isError: true })} />);
    const button = screen.getByRole('button', { name: 'Try again' });
    await user.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent("Still couldn't load.");
    expect(button).toHaveFocus();
    await user.click(button);
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent("Still couldn't load. Tried 2 times."),
    );
  });

  it('leaves focus alone when the user has moved on while the retry was on its way', async () => {
    const user = userEvent.setup();
    let resolve!: (value: { isError: boolean }) => void;
    render(<Page retry={() => new Promise((r) => (resolve = r))} />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const elsewhere = screen.getByRole('textbox', { name: 'Elsewhere' });
    await user.click(elsewhere);
    await act(async () => {
      resolve({ isError: false });
      await Promise.resolve();
    });
    expect(screen.getByText('The blocks')).toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
  });

  it('a notice removed by a background refresh moves focus only if the button had it', async () => {
    const user = userEvent.setup();
    render(<Page retry={() => Promise.resolve({ isError: false })} />);
    act(() => screen.getByRole('button', { name: 'Try again' }).focus());
    await user.keyboard('{Tab}');
    // Focus on the other button in the notice: it goes away too, but it was not ours.
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { name: 'Blocks' })).not.toHaveFocus();
  });

  it('a notice removed while the button has focus (no tap) still moves focus off <body>', async () => {
    render(<Page retry={() => Promise.resolve({ isError: false })} />);
    const button = screen.getByRole('button', { name: 'Try again' });
    act(() => button.focus());
    act(() => screen.getByRole('button', { name: /Hide/ }).click());
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Blocks' })).toHaveFocus());
  });

  it('a double tap sends one retry', async () => {
    const user = userEvent.setup();
    const retry = vi.fn(() => new Promise<{ isError: boolean }>(() => {}));
    render(<Page retry={retry} />);
    await user.dblClick(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
