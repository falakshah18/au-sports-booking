import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

afterEach(() => vi.restoreAllMocks());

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

  // An editor that could not load still has its kept draft in this tab's storage (review of #354,
  // 24 Dec 2026): going to another page loses nothing, closing the tab does.
  it('holdLinks={false}: a link goes at once, closing the tab still asks', async () => {
    const router = createMemoryRouter(
      [
        {
          path: '/admin/settings',
          element: <UnsavedChangesGuard when holdLinks={false} what="the booking rules" />,
        },
        { path: '/admin', element: <p>Home</p> },
      ],
      { initialEntries: ['/admin', '/admin/settings'], initialIndex: 1 },
    );
    render(<RouterProvider router={router} />);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    await act(() => router.navigate('/admin'));
    expect(router.state.location.pathname).toBe('/admin');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // Leave clears the draft (onLeave), so `when` turns false while the navigation is already going:
  // the "saved meanwhile" effect then called proceed() a second time, and React Router threw
  // "Invalid blocker state transition" during render (23 Dec 2026, seen in the editors' tests).
  it('Leave without saving goes once, with no router error, when leaving drops the draft', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    function Editor() {
      const [dirty, setDirty] = useState(true);
      return (
        <>
          <p>Editor</p>
          <UnsavedChangesGuard when={dirty} what="the rules" onLeave={() => setDirty(false)} />
        </>
      );
    }
    const router = createMemoryRouter(
      [
        { path: '/admin/rules', element: <Editor />, errorElement: <p>Route error</p> },
        // A lazy page, as in the app: the navigation stays "proceeding" while its file loads.
        {
          path: '/admin',
          lazy: async () => {
            await new Promise((resolve) => setTimeout(resolve, 30));
            return { element: <p>Home</p> };
          },
        },
      ],
      { initialEntries: ['/admin', '/admin/rules'], initialIndex: 1 },
    );
    render(<RouterProvider router={router} />);
    await act(() => router.navigate('/admin'));
    await userEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }));

    expect(await screen.findByText('Home')).toBeVisible();
    expect(router.state.location.pathname).toBe('/admin');
    expect(screen.queryByText('Route error')).toBeNull();
    const transitions = errors.mock.calls.filter((call) =>
      String(call[0] instanceof Error ? call[0].message : call[0]).includes(
        'Invalid blocker state transition',
      ),
    );
    expect(transitions).toEqual([]);
  });
});
