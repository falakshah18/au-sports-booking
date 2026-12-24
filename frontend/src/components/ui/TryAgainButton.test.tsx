import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from './TryAgainButton';

/*
 * "Try again" on the staff pages' load-error and "Couldn't refresh" notices (review of #354,
 * round 3): the button goes away with its notice when the retry works, which dropped keyboard
 * focus to <body>; a retry that failed again changed nothing on screen and said nothing.
 * (RetryButton.test.tsx before the three Try again helpers were merged.)
 */

const offline = new Error('offline');

/** A query that failed, as useLoadFailure reads it; `refetch` is the retry. */
function failing(refetch: () => Promise<{ isError: boolean }>) {
  return { data: undefined, error: offline, refetch };
}

function Page({
  retry,
  target = false,
}: {
  retry: () => Promise<{ isError: boolean }>;
  target?: boolean;
}) {
  const [failed, setFailed] = useState(true);
  const load = useLoadFailure(
    failing(async () => {
      const result = await retry();
      if (!result.isError) setFailed(false);
      return result;
    }),
  );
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
          <TryAgainButton
            retry={load}
            failedText="Still couldn't load."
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

describe('TryAgainButton (staff pages)', () => {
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

  it('a target that was not focusable is so only until focus leaves it (round 5)', async () => {
    // A table or a list made focusable for good caught every later click inside it, and the next
    // Tab went back to its first row (staff-r4-3).
    function Results() {
      const [failed, setFailed] = useState(true);
      const load = useLoadFailure(
        failing(() => {
          setFailed(false);
          return Promise.resolve({ isError: false });
        }),
      );
      return (
        <main id="main">
          <h1>History</h1>
          <h2 id="own" tabIndex={-1}>
            Charts
          </h2>
          <div id="results">
            {failed ? (
              <TryAgainButton
                retry={load}
                failedText="Still couldn't load."
                focusTarget={() => document.getElementById('results')}
              />
            ) : (
              <p>The rows</p>
            )}
          </div>
          <input aria-label="Elsewhere" />
        </main>
      );
    }
    const user = userEvent.setup();
    render(<Results />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const results = document.getElementById('results')!;
    await waitFor(() => expect(results).toHaveFocus());
    expect(results).toHaveAttribute('tabindex', '-1');
    await user.click(screen.getByRole('textbox', { name: 'Elsewhere' }));
    expect(results).not.toHaveAttribute('tabindex');
    await user.click(screen.getByText('The rows'));
    expect(results).not.toHaveFocus();
    // A target that was focusable already keeps its tabindex.
    expect(screen.getByRole('heading', { name: 'Charts' })).toHaveAttribute('tabindex', '-1');
  });
});
