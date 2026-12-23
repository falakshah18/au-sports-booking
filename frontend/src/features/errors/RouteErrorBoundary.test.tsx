import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isChunkLoadError } from './chunkLoadError';
import { RouteErrorBoundary } from './RouteErrorBoundary';

function Boom({ error }: { error: unknown }): never {
  throw error;
}

function renderWithError(error: unknown) {
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: <Boom error={error} />,
        errorElement: <RouteErrorBoundary />,
      },
    ],
    { initialEntries: ['/'] },
  );
  return render(<RouterProvider router={router} />);
}

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});

describe('isChunkLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: https://example.test/assets/StaffPage-abc.js',
    'error loading dynamically imported module',
    'ChunkLoadError',
    'Loading chunk 7 failed.',
    'Importing a module script failed.',
  ])('recognises %s', (message) => {
    expect(isChunkLoadError(new Error(message))).toBe(true);
    expect(isChunkLoadError({ name: message })).toBe(true);
  });

  it('leaves real render errors and unknown values alone', () => {
    expect(isChunkLoadError(new TypeError('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe('RouteErrorBoundary', () => {
  it('shows an offline-aware load card for a failed lazy import', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    renderWithError(new TypeError('Failed to fetch dynamically imported module: /assets/x.js'));

    expect(screen.getByText("We couldn't load this page")).toBeInTheDocument();
    expect(screen.getByText(/You're offline, and this page hasn't been saved/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Go to home' })).toBeInTheDocument();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  it('keeps the generic error card for a real render error', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderWithError(new TypeError('Cannot read properties of undefined'));
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load this page")).not.toBeInTheDocument();
  });
});
