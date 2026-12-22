import { act, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import { createTestQueryClient, makeMe, renderRoutes } from '@/test/utils';
import { RootLayout } from './RootLayout';

/*
 * The browser tab names the app in full (owner, 22 Dec 2026): "Ahmedabad University Sports
 * Booking", never "AU Sports Booking".
 */
function renderAt(path: string) {
  const queryClient = createTestQueryClient();
  // GET /me is already answered: the layout's session never goes to the network here.
  queryClient.setQueryData(queryKeys.me, makeMe());
  return renderRoutes(
    [
      {
        path: '/',
        element: <RootLayout />,
        children: [
          { path: 'book', element: <p>Book page</p>, handle: { title: 'Book a court' } },
          { path: 'untitled', element: <p>Untitled page</p> },
          {
            path: 'hostile',
            element: <p>Hostile page</p>,
            handle: { title: '<script>alert(1)</script>' },
          },
        ],
      },
    ],
    { initialPath: path, queryClient },
  );
}

describe('RootLayout document title', () => {
  it('is "<page> · Ahmedabad University Sports Booking"', async () => {
    renderAt('/book');
    expect(await screen.findByText('Book page')).toBeInTheDocument();
    await waitFor(() =>
      expect(document.title).toBe('Book a court · Ahmedabad University Sports Booking'),
    );
    expect(document.title).not.toMatch(/\bAU\b/);
  });

  it('is the app name alone for a page without a title', async () => {
    renderAt('/untitled');
    expect(await screen.findByText('Untitled page')).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Ahmedabad University Sports Booking'));
  });

  it('follows navigation', async () => {
    const { router } = renderAt('/untitled');
    await waitFor(() => expect(document.title).toBe('Ahmedabad University Sports Booking'));
    await act(() => router.navigate('/book'));
    await waitFor(() =>
      expect(document.title).toBe('Book a court · Ahmedabad University Sports Booking'),
    );
  });

  it('keeps a hostile title as text (never markup)', async () => {
    renderAt('/hostile');
    expect(await screen.findByText('Hostile page')).toBeInTheDocument();
    await waitFor(() =>
      expect(document.title).toBe(
        '<script>alert(1)</script> · Ahmedabad University Sports Booking',
      ),
    );
    expect(document.head.querySelector('script')).toBeNull();
  });

  it('offers the skip link to the main content', async () => {
    renderAt('/book');
    expect(await screen.findByRole('link', { name: /skip/i })).toHaveAttribute('href', '#main');
  });
});
