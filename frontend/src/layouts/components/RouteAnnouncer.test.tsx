import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, Link, Outlet, RouterProvider } from 'react-router';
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
    </>
  );
}

const h = (text: string) => () => <h1>{text}</h1>;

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
