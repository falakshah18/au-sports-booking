import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NotFoundPage from './NotFoundPage';
import { RouteErrorBoundary } from './RouteErrorBoundary';

/** A route whose page fails to load or render with `error`, under the real error boundary. */
function renderFailing(error: Error, kind: 'lazy' | 'render' = 'lazy') {
  const Boom = () => {
    throw error;
  };
  const router = createMemoryRouter(
    [
      {
        path: '/',
        errorElement: <RouteErrorBoundary />,
        children: [
          kind === 'lazy'
            ? { path: 'privacy', lazy: () => Promise.reject(error) }
            : { path: 'privacy', Component: Boom },
        ],
      },
    ],
    { initialEntries: ['/privacy'] },
  );
  return render(<RouterProvider router={router} />);
}

const offline = (value: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(!value);
const CHUNK_ERRORS = [
  new TypeError('Failed to fetch dynamically imported module: https://x/assets/PrivacyPage-1.js'),
  new TypeError('Importing a module script failed.'),
  new TypeError('error loading dynamically imported module: https://x/assets/BookPage-1.js'),
];

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

/*
 * Raters (22 Dec 2026): in the installed app with no network, /privacy and /book (pages not opened
 * before, so not kept) showed "Something went wrong… tell the sports office", which blames the app,
 * and the page had no heading.
 */
describe('error page when a page cannot load', () => {
  it("renames index.html's own <title> rather than adding a second one", async () => {
    document.head.querySelectorAll('title').forEach((t) => t.remove());
    const staticTitle = document.createElement('title');
    staticTitle.textContent = 'Ahmedabad University Sports Booking';
    document.head.append(staticTitle);
    offline(true);
    renderFailing(CHUNK_ERRORS[0]);
    await screen.findByRole('heading', { level: 1, name: "You're offline" });
    // useDocumentTitle writes in an effect, which can run a task after the heading appears.
    await waitFor(() =>
      expect(staticTitle.textContent).toBe("You're offline · Ahmedabad University Sports Booking"),
    );
    expect(document.querySelectorAll('title')).toHaveLength(1);
  });

  it.each(CHUNK_ERRORS)(
    "says you're offline when the page's file can't load offline (%s)",
    async (error) => {
      offline(true);
      renderFailing(error);
      expect(
        await screen.findByRole('heading', { level: 1, name: "You're offline" }),
      ).toBeVisible();
      expect(screen.getByText(/Connect to the internet/)).toBeInTheDocument();
      expect(screen.queryByText(/sports office/i)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      await waitFor(() =>
        expect(document.title).toBe("You're offline · Ahmedabad University Sports Booking"),
      );
    },
  );

  it('online, a page file that will not load says to check the connection', async () => {
    offline(false);
    renderFailing(CHUNK_ERRORS[0]);
    expect(
      await screen.findByRole('heading', { level: 1, name: "This page couldn't load" }),
    ).toBeVisible();
    expect(screen.getByText(/Check your connection and try again/)).toBeInTheDocument();
  });

  it('a real bug still says something went wrong, as a page heading', async () => {
    offline(false);
    renderFailing(new Error('kaput'), 'render');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Something went wrong' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');
  });

  it('any failure while offline is shown as offline, not as a bug (break it)', async () => {
    offline(true);
    renderFailing(new Error('Cannot read properties of undefined'), 'render');
    expect(await screen.findByRole('heading', { level: 1, name: "You're offline" })).toBeVisible();
  });

  it('Try again reloads the page', async () => {
    offline(true);
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    try {
      renderFailing(CHUNK_ERRORS[1]);
      await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a 404 from the router names the page in the tab', async () => {
    const router = createMemoryRouter(
      [{ path: '/', errorElement: <RouteErrorBoundary />, children: [] }],
      { initialEntries: ['/nope'] },
    );
    render(<RouterProvider router={router} />);
    expect(
      await screen.findByRole('heading', { level: 1, name: "We can't find that page" }),
    ).toBeVisible();
    expect(document.title).toBe('Page not found · Ahmedabad University Sports Booking');
  });
});

describe('NotFoundPage', () => {
  it('matches the other public pages: the University line, then a Playfair page heading', () => {
    const router = createMemoryRouter([{ path: '*', element: <NotFoundPage /> }]);
    render(<RouterProvider router={router} />);
    expect(screen.getByText('Ahmedabad University · Sports')).toBeInTheDocument();
    const heading = screen.getByRole('heading', { level: 1, name: "We can't find that page" });
    expect(heading).toHaveClass('font-display');
    const home = screen.getByRole('link', { name: 'Go to the home page' });
    expect(home).toHaveAttribute('href', '/');
    // The house icon keeps its size when the label wraps (320px at 150% text).
    expect(home.querySelector('svg')).toHaveClass('shrink-0');
    expect(document.body.textContent).not.toMatch(/\bAU\b/);
  });

  it('ends in the credit line, left-aligned with the page text', () => {
    const router = createMemoryRouter([{ path: '*', element: <NotFoundPage /> }]);
    render(<RouterProvider router={router} />);
    const credit = document.querySelector<HTMLElement>('[data-site-credit]')!;
    expect(credit.textContent).toBe('Developed by the Centre for Learning Futures');
    expect(credit).toHaveClass('text-left');
    expect(credit.closest('main')).toBe(screen.getByRole('main'));
    // It keeps the bottom of the window on a short page (30 Dec 2026).
    expect(credit.previousElementSibling!.className).toContain('flex-1');
  });

  it("clears the status bar on an iPhone's installed app (safe area at the top)", () => {
    const router = createMemoryRouter([{ path: '*', element: <NotFoundPage /> }]);
    render(<RouterProvider router={router} />);
    expect(screen.getByRole('main').firstElementChild!.className).toContain(
      'env(safe-area-inset-top)',
    );
  });
});
