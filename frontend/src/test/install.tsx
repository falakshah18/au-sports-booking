import { act, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { InstallSheet } from '@/features/install/InstallSheet';
import { UpdateNotifier } from '@/pwa/UpdateNotifier';

/** The install popup's title (the app's full name, never shortened). */
export const INSTALL_TITLE = 'Install Ahmedabad University Sports Booking';

/** The install popup, or null. */
export const installSheet = () => screen.queryByRole('dialog', { name: INSTALL_TITLE });

/** The popup's steps as read out: each list item without its decorative number. */
export function installSteps(dialog: HTMLElement): string[] {
  return within(dialog)
    .getAllByRole('listitem')
    .map((item) =>
      [...item.childNodes]
        .filter((node) => !(node instanceof Element && node.getAttribute('aria-hidden') === 'true'))
        .map((node) => node.textContent)
        .join(''),
    );
}

/** A service-worker updater whose "new version is ready" the test switches on. */
export function fakeUpdater(initial = false) {
  let ready = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => ready,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    applyUpdate: vi.fn(),
    start: vi.fn(),
    set(value: boolean) {
      ready = value;
      listeners.forEach((listener) => listener());
    },
  };
}

const page = (name: string) => (
  <main id="main">
    <h1>{name}</h1>
  </main>
);

/** The popup as the app mounts it (RootLayout): beside every page, inside the router. */
export function renderInstallSheetAt(path: string, { updater = fakeUpdater() } = {}) {
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <>
            <Outlet />
            <InstallSheet />
          </>
        ),
        children: [
          { path: 'login', element: page('Sign in') },
          { path: 'book', element: page('Book a court') },
          { path: 'my-bookings', element: page('My bookings') },
          { path: 'admin', element: page('Home') },
          { path: 'admin/today', element: page('Today') },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  const view = render(
    <ToastProvider>
      <RouterProvider router={router} />
      <UpdateNotifier updater={updater} />
    </ToastProvider>,
  );
  return { ...view, router, updater };
}

/** Let fake time pass, then let the lazy panel and React settle. */
export async function passTime(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Fire `beforeinstallprompt` as Chrome, Edge and Samsung Internet do. */
export function fireInstallEvent({
  outcome = 'accepted',
  prompt = vi.fn().mockResolvedValue(undefined),
}: { outcome?: 'accepted' | 'dismissed'; prompt?: () => unknown } = {}) {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt,
    userChoice: Promise.resolve({ outcome, platform: 'web' }),
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return { event, prompt };
}
