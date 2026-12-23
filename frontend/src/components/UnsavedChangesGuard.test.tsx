import { act, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { UnsavedChangesGuard } from './UnsavedChangesGuard';

/*
 * The leave guard on the Booking rules, Rules & regulations and privacy editors (raters,
 * 22 Dec 2026). It holds what the person does (a link, Back), not the app's own redirects: a
 * 403 FORBIDDEN_ROLE (a Super admin made an Admin while editing) sends them home with
 * `replace`, and that must go through (attacks.test.tsx "leaves the page the role lost").
 */
function setup() {
  const router = createMemoryRouter(
    [
      {
        path: '/admin/settings',
        element: <UnsavedChangesGuard when what="the booking rules" />,
      },
      { path: '/admin', element: <p>Home</p> },
      { path: '/login', element: <p>Sign in</p> },
    ],
    { initialEntries: ['/admin', '/admin/settings'], initialIndex: 1 },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('UnsavedChangesGuard', () => {
  it('holds a link to another page and asks first', async () => {
    const router = setup();
    await act(() => router.navigate('/admin'));
    expect(router.state.location.pathname).toBe('/admin/settings');
    expect(await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).toBeVisible();
  });

  it('holds Back', async () => {
    const router = setup();
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe('/admin/settings');
    expect(await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).toBeVisible();
  });

  it("lets the app's own redirect through (replace: the role was lost, the session ended)", async () => {
    const router = setup();
    await act(() => router.navigate('/admin', { replace: true }));
    expect(router.state.location.pathname).toBe('/admin');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('never holds the way to sign in', async () => {
    const router = setup();
    await act(() => router.navigate('/login?next=%2Fadmin%2Fsettings'));
    expect(router.state.location.pathname).toBe('/login');
  });
});
