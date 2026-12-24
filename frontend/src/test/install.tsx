import { act, render, screen } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { InstallSheet } from '@/features/install/InstallSheet';
import { UpdateNotifier } from '@/pwa/UpdateNotifier';

/** The install popup's title: short, so the card stays small (owner, 23 Dec 2026). */
export const INSTALL_TITLE = 'Install the app';

/** The install popup, or null. */
export const installSheet = () => screen.queryByRole('dialog', { name: INSTALL_TITLE });

/**
 * The popup's text under the title, as read out (its accessible description): one line per
 * paragraph, icons silent, "···" read as "More". The Install button's line, or the one-line
 * Add to Home Screen instruction and its short hint.
 */
export function installText(dialog: HTMLElement): string[] {
  const description = document.getElementById(dialog.getAttribute('aria-describedby') ?? '');
  if (!description) return [];
  const paragraphs = description.matches('p')
    ? [description]
    : [...description.querySelectorAll('p')];
  return paragraphs.map((p) => (p.textContent ?? '').replace(/\s+/g, ' ').trim());
}

/** The space the card asks the page to keep free at the bottom (set on <html> while it shows). */
export const installCardSpace = () =>
  document.documentElement.style.getPropertyValue('--install-card-space');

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
