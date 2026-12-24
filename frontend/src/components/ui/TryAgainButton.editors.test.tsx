import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { keepFocusOnPage } from './focusHandOff';
import { TryAgainButton } from './TryAgainButton';

/*
 * Round 2 of the #354 review (editors-r2-2, -r2-3, -r2-4): a control that goes away when it works
 * left keyboard focus on <body>, and a Try again that failed looked exactly as before.
 * (features/settings/useRetry.test.tsx before the three Try again helpers were merged.)
 */
const offline = new Error('offline');
afterEach(() => {
  document.body.innerHTML = '';
});

describe('keepFocusOnPage', () => {
  function page() {
    document.body.innerHTML =
      '<h1 tabindex="-1">Title</h1><div id="banner"><button>Dismiss</button></div><textarea></textarea>';
    return {
      heading: document.querySelector('h1')!,
      banner: document.getElementById('banner')!,
      button: document.querySelector('button')!,
      box: document.querySelector('textarea')!,
    };
  }

  it('focus inside the part going away moves to the heading', () => {
    const { heading, banner, button } = page();
    button.focus();
    keepFocusOnPage(banner, heading);
    expect(heading).toHaveFocus();
  });

  it('focus on <body> moves to the heading', () => {
    const { heading, banner } = page();
    keepFocusOnPage(banner, heading);
    expect(heading).toHaveFocus();
  });

  it('focus the person moved elsewhere stays', () => {
    const { heading, banner, box } = page();
    box.focus();
    keepFocusOnPage(banner, heading);
    expect(box).toHaveFocus();
  });
});

/**
 * A refetch answer held until the test lets it go. A 20 ms timer raced the clicks on a busy
 * machine: the answer came before the test looked for "Trying again…", or before the second tap.
 */
function held() {
  let release!: () => void;
  const until = new Promise<void>((resolve) => (release = resolve));
  return { until, release };
}

/** A notice with Try again, as the editors show it; `answers` are the refetch results in turn. */
function Notice({ answers, hold }: { answers: boolean[]; hold?: Promise<void> }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [failures, setFailures] = useState(1);
  const [shown, setShown] = useState(true);
  const query = {
    data: undefined,
    error: offline,
    errorUpdatedAt: failures,
    refetch: async () => {
      await (hold ?? new Promise((resolve) => setTimeout(resolve, 20)));
      const ok = answers.shift() ?? false;
      if (ok) setShown(false);
      else setFailures((n) => n + 1);
      return { isError: !ok, errorUpdatedAt: ok ? failures : failures + 1 };
    },
  };
  const retry = useLoadFailure(query);
  const { trying: retrying, failedAgain } = retry;
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>
        Booking rules
      </h1>
      {shown ? (
        <div role="status">
          <span>{retrying ? 'Trying again…' : failedAgain ? 'Still failing' : 'Failing'}</span>
          <TryAgainButton retry={retry} focusTarget={() => heading.current} />
        </div>
      ) : null}
      <button onClick={() => setFailures((n) => n + 1)}>Fail some other way</button>
    </>
  );
}

describe('TryAgainButton (Super admin editors)', () => {
  it('works: the notice goes and focus moves to the heading', async () => {
    render(<Notice answers={[true]} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Booking rules' })).toHaveFocus();
  });

  it('fails: busy while it runs, then "still", and focus stays on the button', async () => {
    const answer = held();
    render(<Notice answers={[false]} hold={answer.until} />);
    const user = userEvent.setup();
    const again = screen.getByRole('button', { name: 'Try again' });
    await user.click(again);
    expect(screen.getByRole('status')).toHaveTextContent('Trying again…');
    expect(again).toHaveAttribute('aria-busy', 'true');
    answer.release();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Still failing'));
    expect(again).toHaveFocus();
  });

  it('a later failure of another kind is not called "still"', async () => {
    render(<Notice answers={[false]} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Still failing'));
    await user.click(screen.getByRole('button', { name: 'Fail some other way' }));
    expect(screen.getByRole('status')).toHaveTextContent(/^Failing/);
  });

  it('a double tap sends one request', async () => {
    let calls = 0;
    const answer = held();
    function Counted() {
      const retry = useLoadFailure({
        data: undefined,
        error: offline,
        errorUpdatedAt: 1,
        refetch: async () => {
          calls++;
          await answer.until;
          return { isError: true, errorUpdatedAt: 2 };
        },
      });
      return <TryAgainButton retry={retry} />;
    }
    render(<Counted />);
    const user = userEvent.setup();
    const again = screen.getByRole('button', { name: 'Try again' });
    await user.dblClick(again);
    answer.release();
    await waitFor(() => expect(again).not.toHaveAttribute('aria-busy'));
    expect(calls).toBe(1);
  });
});
