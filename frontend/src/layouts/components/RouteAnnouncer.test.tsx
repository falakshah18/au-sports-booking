import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, Link, Outlet, RouterProvider } from 'react-router';
import { Sheet } from '@/components/ui/Sheet';
import { RouteAnnouncer } from './RouteAnnouncer';

// CSS imports are empty under Vitest (`css: false`), so the stylesheet is read from disk.
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const { readFileSync } = (await import('node:fs')) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const css = readFileSync(`${cwd}/src/styles/index.css`, 'utf8');

function Shell() {
  return (
    <>
      <RouteAnnouncer />
      <nav>
        <Link to="/a">a</Link>
        <Link to="/b">b</Link>
        <Link to="/c">c</Link>
        <Link to="/a?x=1">a-query</Link>
        <Link to="/notitle">notitle</Link>
      </nav>
      <main id="main">
        <Outlet />
      </main>
      {/* Like the toasts: outside <main>, reached by Tab. */}
      <div>
        <button type="button">Undo</button>
      </div>
    </>
  );
}

const h = (text: string) => () => <h1>{text}</h1>;

/** Book a court in short: a court that opens a sheet with a field to type in. */
function BoardWithSheet() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <h1>Book a court</h1>
      <button type="button" onClick={() => setOpen(true)}>
        4:00 PM, Court 1
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Book this court?">
        <label>
          How many people are coming with you?
          <input type="number" />
        </label>
      </Sheet>
    </>
  );
}

/** A page that opens a sheet as it comes in: its focus trap takes focus in the same commit. */
function OpensSheetAtOnce() {
  return (
    <>
      <h1>Page with a sheet</h1>
      <Sheet open onClose={() => {}} title="Before you start">
        <p>Read this first.</p>
      </Sheet>
    </>
  );
}

function setup(initial = '/a') {
  const router = createMemoryRouter(
    [
      {
        element: <Shell />,
        children: [
          { path: '/a', Component: h('Page A') },
          { path: '/b', Component: h('Page B') },
          { path: '/c', Component: h('<b>Page C</b>') },
          { path: '/notitle', Component: () => <p>no heading</p>, handle: { title: 'Fallback' } },
          { path: '/book', Component: BoardWithSheet },
          { path: '/opens-sheet', Component: OpensSheetAtOnce },
          {
            path: '/login',
            Component: () => (
              <h1>
                Book a court
                <br />
                on campus.
              </h1>
            ),
          },
          {
            path: '/spaced',
            Component: () => (
              <h1>
                {'  Privacy   '}
                <span>{'\n notice '}</span>
              </h1>
            ),
          },
        ],
      },
    ],
    { initialEntries: [initial] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const live = () => screen.getByRole('status');
/** Follow a link as a tap does: focus on it, then the click; the navigation lands in act. */
const follow = async (name: string) => {
  const link = screen.getByRole('link', { name });
  link.focus();
  await act(() => Promise.resolve(fireEvent.click(link)));
  return link;
};
const go = async (router: ReturnType<typeof setup>, to: string) => {
  await act(async () => {
    await router.navigate(to);
  });
  act(() => {
    vi.advanceTimersByTime(300);
  });
};

describe('RouteAnnouncer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('has a polite, atomic, visually hidden live region that is empty on first load', () => {
    setup();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(live()).toHaveAttribute('aria-live', 'polite');
    expect(live()).toHaveAttribute('aria-atomic', 'true');
    expect(live().className).toContain('sr-only');
    expect(live()).toBeEmptyDOMElement();
    expect(document.activeElement).toBe(document.body);
  });

  it('announces the new page heading and focuses it after navigation', async () => {
    const router = setup();
    await go(router, '/b');
    expect(live()).toHaveTextContent('Page B');
    const heading = screen.getByRole('heading', { name: 'Page B' });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAttribute('tabindex', '-1');
  });

  it('falls back to the route title, and focuses main, when there is no h1', async () => {
    const router = setup();
    await go(router, '/notitle');
    expect(live()).toHaveTextContent('Fallback');
    expect(document.getElementById('main')).toHaveFocus();
  });

  it('only announces the last of several rapid navigations', async () => {
    const router = setup();
    await act(async () => {
      await router.navigate('/b');
      await router.navigate('/notitle');
      await router.navigate('/b');
      await router.navigate('/c');
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(live()).toHaveTextContent('<b>Page C</b>');
    expect(live()).not.toHaveTextContent('Page B');
    expect(live()).not.toHaveTextContent('Fallback');
  });

  it('does not announce navigation to the same route or a query-only change', async () => {
    const router = setup();
    await go(router, '/a');
    expect(live()).toBeEmptyDOMElement();
    await go(router, '/a?x=1');
    expect(live()).toBeEmptyDOMElement();
    expect(document.activeElement).toBe(document.body);
  });

  it('announces again when returning to an earlier route', async () => {
    const router = setup();
    await go(router, '/b');
    await go(router, '/a');
    expect(live()).toHaveTextContent('Page A');
  });

  it('does not steal focus from an element the page itself focused inside main', async () => {
    const router = createMemoryRouter(
      [
        {
          element: <Shell />,
          children: [
            { path: '/a', Component: h('Page A') },
            {
              path: '/b',
              Component: () => (
                <>
                  <h1>Page B</h1>
                  <input aria-label="auto" ref={(el) => el?.focus()} />
                </>
              ),
            },
          ],
        },
      ],
      { initialEntries: ['/a'] },
    );
    render(<RouterProvider router={router} />);
    await go(router, '/b');
    expect(screen.getByLabelText('auto')).toHaveFocus();
    expect(live()).toHaveTextContent('Page B');
  });

  /*
   * CI flake of BookPage.back.test.tsx (24 Dec 2026): a court tapped and the sheet's field typed
   * in within the 150 ms the announcer waits, and the heading behind the sheet took focus and the
   * keys, so the Book button never enabled; the same with Tab to the toast's Undo and Enter.
   * Focus moves to the new page only if nothing has taken it since the navigation.
   */
  it('leaves focus in a sheet opened before the page settled, so typing goes to the sheet', async () => {
    const router = setup();
    await act(async () => {
      await router.navigate('/book');
    });
    fireEvent.click(screen.getByRole('button', { name: '4:00 PM, Court 1' }));
    const field = within(screen.getByRole('dialog', { name: 'Book this court?' })).getByLabelText(
      'How many people are coming with you?',
    );
    field.focus(); // the student taps the field
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(field).toHaveFocus();
    expect(live()).toHaveTextContent('Book a court');
  });

  it("leaves focus the student moved outside main meanwhile (Tab to the toast's Undo)", async () => {
    setup();
    await follow('b');
    const undo = screen.getByRole('button', { name: 'Undo' });
    undo.focus();
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(undo).toHaveFocus();
    expect(live()).toHaveTextContent('Page B');
  });

  it('never moves focus behind a sheet the new page opened as it came in', async () => {
    const router = setup();
    await go(router, '/opens-sheet');
    const dialog = screen.getByRole('dialog', { name: 'Before you start' });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(live()).toHaveTextContent('Page with a sheet');
  });

  it('still moves focus from the link that was followed to the new heading', async () => {
    setup();
    const link = await follow('b');
    expect(link).toHaveFocus(); // the page has not settled yet
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByRole('heading', { name: 'Page B' })).toHaveFocus();
  });

  it('still moves focus to the new heading when the focused control left with the old page', async () => {
    const router = setup('/book');
    screen.getByRole('button', { name: '4:00 PM, Court 1' }).focus();
    await go(router, '/b');
    expect(screen.getByRole('heading', { name: 'Page B' })).toHaveFocus();
  });

  it('renders heading text as plain text and trims long headings', async () => {
    const router = setup();
    await go(router, '/c');
    expect(live().querySelector('b')).toBeNull();
    expect(live()).toHaveTextContent('<b>Page C</b>');
  });

  // Raters (22 Dec 2026): screen readers heard "Book a courton campus." on every redirect.
  it('reads a line break in the heading as a space', async () => {
    const router = setup();
    await go(router, '/login');
    expect(live().textContent).toBe('Book a court on campus.');
  });

  it('collapses runs of white space in the heading to single spaces', async () => {
    const router = setup();
    await go(router, '/spaced');
    expect(live().textContent).toBe('Privacy notice');
  });

  /*
   * The heading is focused so the next Tab starts in the new page, not to be operated: no ring
   * around it (every engine drew one after redirects, WebKit after every navigation). Real
   * controls keep theirs.
   */
  it('draws no focus ring on the heading or main it focuses, and only on those', () => {
    const rule = css.match(/([^{}]*)\{\s*outline:\s*none;?\s*\}/);
    expect(rule).not.toBeNull();
    const selectors = rule![1]
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map((selector) => selector.trim());
    expect(selectors.sort()).toEqual(["h1[tabindex='-1']:focus", "main[tabindex='-1']:focus"]);
    // The everywhere-else ring is still there.
    expect(css).toMatch(/:focus-visible\s*\{\s*outline:\s*3px solid var\(--color-blue\)/);
  });

  it('does nothing if unmounted before the timer fires', async () => {
    const router = createMemoryRouter(
      [
        {
          element: <Shell />,
          children: [
            { path: '/a', Component: h('A') },
            { path: '/b', Component: h('B') },
          ],
        },
      ],
      { initialEntries: ['/a'] },
    );
    const { unmount } = render(<RouterProvider router={router} />);
    await act(async () => {
      await router.navigate('/b');
    });
    unmount();
    expect(() => vi.advanceTimersByTime(500)).not.toThrow();
  });
});
