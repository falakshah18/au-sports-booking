import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { useLoadFailure, type RetryResult } from '@/lib/useLoadFailure';
import { KeepFocus } from './KeepFocus';
import { TryAgainButton } from './TryAgainButton';

/*
 * The one Try again button and the focus hand-off it shares with KeepFocus, written failing
 * first: what the three old buttons did between them (a status line only where asked for, busy
 * while the page loads by itself, focus never left on <body>), and the ways to break the hand-off
 * (the target removed, replaced, or removed while it holds focus; a retry from a page left behind).
 */
const offline = new Error('offline');

/** A notice for a query that failed; `answer` is what each Try again gets back. */
function Notice({
  answer,
  focusTarget,
  failedText,
  loading,
  heading = 'Blocks',
}: {
  answer: () => Promise<RetryResult>;
  focusTarget?: () => HTMLElement | null | undefined;
  failedText?: string;
  loading?: boolean;
  heading?: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const load = useLoadFailure({
    data: loaded ? ['rows'] : undefined,
    error: loaded ? null : offline,
    refetch: async () => {
      const result = await answer();
      if (!result.isError) setLoaded(true);
      return result;
    },
  });
  return (
    <main id="main">
      <h1>{heading}</h1>
      <input aria-label="Elsewhere" />
      {load.failed ? (
        <div role="region" aria-label="Notice">
          <TryAgainButton
            retry={load}
            focusTarget={focusTarget}
            failedText={failedText}
            loading={loading}
          />
        </div>
      ) : (
        <p>The rows</p>
      )}
    </main>
  );
}

const works = () => Promise.resolve({ isError: false, errorUpdatedAt: 0 });
const fails = () => Promise.resolve({ isError: true, errorUpdatedAt: 0 });

describe('TryAgainButton: one button for every page', () => {
  it('without failedText it adds nothing beside the button (the notice says "still")', async () => {
    const user = userEvent.setup();
    render(<Notice answer={fails} />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveAttribute('aria-busy'),
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('with failedText, a status line that is on the page before it has anything to say', () => {
    render(<Notice answer={fails} failedText="Still couldn't load." />);
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('`loading` keeps it busy while the page loads by itself (the editors)', () => {
    render(<Notice answer={fails} loading />);
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveAttribute('aria-busy', 'true');
  });

  it('a tap that left focus on <body> and failed: focus goes to Try again, never <body>', async () => {
    // Safari and Firefox on a Mac do not focus a tapped button.
    render(<Notice answer={fails} />);
    const button = screen.getByRole('button', { name: 'Try again' });
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      button.click();
      await Promise.resolve();
    });
    await waitFor(() => expect(button).toHaveFocus());
  });

  it('a tap that left focus on <body> and worked: focus goes to the page heading', async () => {
    render(<Notice answer={works} />);
    await act(async () => {
      screen.getByRole('button', { name: 'Try again' }).click();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Blocks' })).toHaveFocus());
  });
});

describe('TryAgainButton, break-it: the target being removed while focused', () => {
  it('the target goes in the same render as the button: the page heading, not <body>', async () => {
    function Page() {
      const [loaded, setLoaded] = useState(false);
      const load = useLoadFailure({
        data: loaded ? ['rows'] : undefined,
        error: loaded ? null : offline,
        refetch: () => {
          setLoaded(true);
          return works();
        },
      });
      return (
        <main id="main">
          <h1>History</h1>
          {load.failed ? (
            <section>
              <h2 id="target" tabIndex={-1}>
                Charts
              </h2>
              <TryAgainButton retry={load} focusTarget={() => document.getElementById('target')} />
            </section>
          ) : (
            <p>The rows</p>
          )}
        </main>
      );
    }
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'History' })).toHaveFocus());
  });

  it('the target is replaced in that render: focus goes to the one on the page now', async () => {
    function Page() {
      const [loaded, setLoaded] = useState(false);
      const load = useLoadFailure({
        data: loaded ? ['rows'] : undefined,
        error: loaded ? null : offline,
        refetch: () => {
          setLoaded(true);
          return works();
        },
      });
      return (
        <main id="main">
          <h1>History</h1>
          {load.failed ? (
            <section key="failed">
              <h2 id="target" tabIndex={-1}>
                Charts (old)
              </h2>
              <TryAgainButton retry={load} focusTarget={() => document.getElementById('target')} />
            </section>
          ) : (
            <section key="loaded">
              <h2 id="target" tabIndex={-1}>
                Charts
              </h2>
            </section>
          )}
        </main>
      );
    }
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Charts' })).toHaveFocus());
  });

  it('the target removed while it holds focus keeps no tabindex it was lent (no blur fires)', async () => {
    // Chrome, Firefox and jsdom fire no blur on a focused node that is removed: the lent tabindex
    // stayed for good, so the node, put back (a list re-sorted), caught every click again.
    function Page({ showResults }: { showResults: boolean }) {
      const [loaded, setLoaded] = useState(false);
      const load = useLoadFailure({
        data: loaded ? ['rows'] : undefined,
        error: loaded ? null : offline,
        refetch: () => {
          setLoaded(true);
          return works();
        },
      });
      return (
        <main id="main">
          <h1>History</h1>
          {showResults && (
            <div id="results">
              {load.failed ? (
                <TryAgainButton
                  retry={load}
                  focusTarget={() => document.getElementById('results')}
                />
              ) : (
                <p>The rows</p>
              )}
            </div>
          )}
          <input aria-label="Elsewhere" />
        </main>
      );
    }
    const user = userEvent.setup();
    const { rerender } = render(<Page showResults />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const results = document.getElementById('results')!;
    await waitFor(() => expect(results).toHaveFocus());
    expect(results).toHaveAttribute('tabindex', '-1');
    rerender(<Page showResults={false} />);
    expect(results.isConnected).toBe(false);
    await user.click(screen.getByRole('textbox', { name: 'Elsewhere' }));
    expect(results).not.toHaveAttribute('tabindex');
    // Put back, it is not focusable.
    screen.getByRole('main').append(results);
    await user.click(screen.getByText('The rows'));
    expect(results).not.toHaveFocus();
  });

  it('a KeepFocus part whose target goes with it: the page heading', async () => {
    function Page() {
      const [shown, setShown] = useState(true);
      return (
        <main id="main">
          <h1>Booking rules</h1>
          {shown && (
            <>
              <h2 id="target" tabIndex={-1}>
                Saved — please note
              </h2>
              <KeepFocus focusTarget={() => document.getElementById('target')}>
                <button onClick={() => setShown(false)}>Dismiss</button>
              </KeepFocus>
            </>
          )}
        </main>
      );
    }
    const user = userEvent.setup();
    render(<Page />);
    act(() => screen.getByRole('button', { name: 'Dismiss' }).focus());
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Booking rules' })).toHaveFocus(),
    );
  });
});

describe('TryAgainButton, break-it: a retry from a page left behind', () => {
  it("fails after its page has gone: it does not pull focus onto the next page's Try again", async () => {
    let fail!: (result: RetryResult) => void;
    const slow = () => new Promise<RetryResult>((resolve) => (fail = resolve));
    function App() {
      const [page, setPage] = useState<'first' | 'second'>('first');
      return (
        <>
          <button onClick={() => setPage('second')}>Next page</button>
          {page === 'first' ? (
            <Notice key="first" answer={slow} heading="First" />
          ) : (
            <Notice key="second" answer={fails} heading="Second" />
          )}
        </>
      );
    }
    render(<App />);
    // A tap on the first page's Try again (focus stays on <body>), then the page changes.
    await act(async () => {
      screen.getByRole('button', { name: 'Try again' }).click();
      await Promise.resolve();
    });
    await act(async () => {
      screen.getByRole('button', { name: 'Next page' }).click();
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: 'Second' })).toBeInTheDocument();
    const elsewhere = screen.getByRole('textbox', { name: 'Elsewhere' });
    act(() => elsewhere.focus());
    act(() => elsewhere.blur());
    await act(async () => {
      fail({ isError: true, errorUpdatedAt: 0 });
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveFocus();
  });
});

/*
 * Second review of the merge (24 Dec 2026), written failing first: a tap's hand-off lasted the
 * whole request, so picking another sport or day while it ran moved focus (and the page) to the
 * heading; leaving the page with focus on Try again focused the next page's heading; a failed
 * retry pulled focus back after a click elsewhere; and toggling `failedText` remounted the button.
 */
describe('TryAgainButton, break-it: hand focus on only for what this Try again did', () => {
  async function settle() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('a tap, then another sport picked while it runs: focus stays where it was, not the heading', async () => {
    function Board() {
      const [sport, setSport] = useState('badminton');
      const failing = sport === 'badminton';
      const load = useLoadFailure(
        {
          data: undefined,
          error: failing ? offline : null,
          refetch: () => new Promise<RetryResult>(() => {}),
        },
        sport,
      );
      return (
        <main id="main">
          <h1 tabIndex={-1}>Book a court</h1>
          <button onClick={() => setSport('squash')}>Squash</button>
          {load.failed ? (
            <TryAgainButton retry={load} focusTarget={() => document.querySelector('h1')} />
          ) : (
            <p>Loading the times</p>
          )}
        </main>
      );
    }
    render(<Board />);
    // Safari: neither tap moves focus off <body>.
    act(() => screen.getByRole('button', { name: 'Try again' }).click());
    act(() => screen.getByRole('button', { name: 'Squash' }).click());
    await settle();
    expect(screen.getByText('Loading the times')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Book a court' })).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it('a tap that worked after the notice had already gone: focus still goes to the heading', async () => {
    let answer!: (result: RetryResult) => void;
    function Page() {
      const [loaded, setLoaded] = useState(false);
      const load = useLoadFailure({
        data: loaded ? ['rows'] : undefined,
        error: loaded ? null : offline,
        refetch: () => {
          // The page hears of the data before refetch() settles.
          setLoaded(true);
          return new Promise<RetryResult>((resolve) => (answer = resolve));
        },
      });
      return (
        <main id="main">
          <h1>Blocks</h1>
          {load.failed ? <TryAgainButton retry={load} /> : <p>The rows</p>}
        </main>
      );
    }
    render(<Page />);
    act(() => screen.getByRole('button', { name: 'Try again' }).click());
    await settle();
    expect(screen.getByText('The rows')).toBeInTheDocument();
    await act(async () => {
      answer({ isError: false, errorUpdatedAt: 0 });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Blocks' })).toHaveFocus());
  });

  it('leaving the page while Try again has focus: nothing on the next page is focused', async () => {
    const never = () => new Promise<RetryResult>(() => {});
    function Site({ page }: { page: 'first' | 'second' }) {
      return page === 'first' ? (
        <Notice key="first" answer={never} heading="First" />
      ) : (
        <main id="main">
          <h1>Second</h1>
        </main>
      );
    }
    const { rerender } = render(<Site page="first" />);
    act(() => screen.getByRole('button', { name: 'Try again' }).focus());
    try {
      // The router changes the address, then draws the next page (Back, a link, a shortcut).
      window.history.pushState({}, '', '/second');
      rerender(<Site page="second" />);
      await settle();
      expect(screen.getByRole('heading', { name: 'Second' })).not.toHaveFocus();
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('a click elsewhere while a slow Try again runs, then it fails: focus is not pulled back', async () => {
    let fail!: (result: RetryResult) => void;
    const slow = () => new Promise<RetryResult>((resolve) => (fail = resolve));
    const user = userEvent.setup();
    render(<Notice answer={slow} />);
    const button = screen.getByRole('button', { name: 'Try again' });
    await user.click(button);
    expect(button).toHaveFocus();
    // Chrome: a click on a blank part of the page leaves focus on <body>.
    act(() => button.blur());
    await act(async () => {
      fail({ isError: true, errorUpdatedAt: 0 });
      await Promise.resolve();
    });
    await settle();
    expect(button).not.toHaveFocus();
  });

  it('failedText set or cleared while the button has focus: focus stays on it', () => {
    function Toggle({ text }: { text?: string }) {
      const load = useLoadFailure({ data: undefined, error: offline, refetch: fails });
      return (
        <main id="main">
          <h1>Today</h1>
          <TryAgainButton retry={load} failedText={text} />
        </main>
      );
    }
    const { rerender } = render(<Toggle />);
    act(() => screen.getByRole('button', { name: 'Try again' }).focus());
    rerender(<Toggle text="Still couldn't refresh." />);
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
    rerender(<Toggle />);
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
  });
});

describe('focus hand-off, break-it: a target that cannot take focus, a window left (second review)', () => {
  it('the target is on the page but will not take focus (hidden): the heading gets it', async () => {
    const user = userEvent.setup();
    let target: HTMLElement | null = null;
    function Page() {
      return (
        <div
          ref={(node) => {
            if (node) node.focus = () => {};
            target = node;
          }}
        >
          The rows, hidden for now
        </div>
      );
    }
    function Both() {
      const [loaded, setLoaded] = useState(false);
      const load = useLoadFailure({
        data: loaded ? ['rows'] : undefined,
        error: loaded ? null : offline,
        refetch: () => {
          setLoaded(true);
          return Promise.resolve({ isError: false, errorUpdatedAt: 0 });
        },
      });
      return (
        <main id="main">
          <h1>Blocks</h1>
          <Page />
          {load.failed && <TryAgainButton retry={load} focusTarget={() => target} />}
        </main>
      );
    }
    render(<Both />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Blocks' })).toHaveFocus());
  });

  it('the window loses focus while the lent target has it: it keeps its tabindex till focus moves on', async () => {
    const user = userEvent.setup();
    render(
      <Notice answer={works} focusTarget={() => document.querySelector<HTMLElement>('main p')} />,
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const rows = await screen.findByText('The rows');
    await waitFor(() => expect(rows).toHaveFocus());
    // Another window or app: blur fires, but focus is still on the rows when the person comes back.
    act(() => {
      rows.dispatchEvent(new FocusEvent('blur'));
    });
    expect(rows).toHaveAttribute('tabindex', '-1');
    await user.click(screen.getByRole('textbox', { name: 'Elsewhere' }));
    expect(rows).not.toHaveAttribute('tabindex');
  });
});
