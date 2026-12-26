import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId, type PersonaId } from '@/mocks/personas';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { UpdateNotifier } from '@/pwa/UpdateNotifier';
import { findSlotCell, freeCell } from '@/features/booking/board.testUtils';
import { routes } from '@/router';
import { renderApp } from '@/test/app';
import { PHONES, stubDevice } from '@/test/device';
import {
  fakeUpdater,
  fireInstallEvent,
  INSTALL_TITLE,
  installCardSpace,
  installSheet,
  installText,
  passTime,
} from '@/test/install';
import { createTestQueryClient } from '@/test/utils';
import { INSTALL_SHEET_DELAY_MS } from './InstallSheet';

/*
 * The install popup in the whole app (real routes, guards, layouts, lazy pages, SessionProvider)
 * against the MSW mock backend: where it appears, where it never does, and how it waits for the
 * update toast. The page loads with time running; the popup's own delay is then stepped by hand.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-11T14:20:00+05:30') });
});
afterEach(() => {
  vi.useRealTimers();
});

const signInHeading = () =>
  screen.findByRole('heading', { name: /Book a court\s*on campus\./ }, { timeout: 15_000 });

describe('the install popup in the app', () => {
  it('Android: appears on the sign-in page only after the delay, and one tap installs', async () => {
    stubDevice(PHONES.android);
    renderApp('/login', { persona: 'signed_out' });
    await signInHeading();
    // The browser offers installation once the page has loaded: the delay starts now.
    const { prompt } = fireInstallEvent();
    expect(installSheet()).not.toBeInTheDocument();
    await passTime(INSTALL_SHEET_DELAY_MS);
    const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
    // The sign-in footer offers the same install, and both stay usable.
    expect(screen.getByRole('button', { name: 'Install the app' })).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Install' }));
    expect(prompt).toHaveBeenCalledTimes(1);
    await passTime(0);
    expect(installSheet()).not.toBeInTheDocument();
  });

  it('sign-in page: the card at the bottom, and the page keeps room for it below the footer', async () => {
    stubDevice(PHONES.android);
    const { container } = renderApp('/login', { persona: 'signed_out' });
    await signInHeading();
    fireInstallEvent();
    await passTime(INSTALL_SHEET_DELAY_MS);
    const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
    expect(sheet.className).toMatch(/(^|\s)bottom-\[/);
    expect(installCardSpace()).toMatch(/px$/);
    // Below lg the page's scroll area ends in a spacer as tall as the card's space, so the Google
    // button, the help footer and "Install the app" can all be scrolled above the card.
    const spacer = container.querySelector('[data-install-card-spacer]');
    expect(spacer).not.toBeNull();
    expect(spacer!.className).toMatch(/--install-card-space/);
    // ...below a <main> that grows with its content and never shrinks (a landscape phone,
    // 200% text), so the spacer always adds its full height of room.
    expect(spacer!.previousElementSibling).toBe(document.getElementById('main'));
    expect(document.getElementById('main')!.className).toMatch(/(^|\s)shrink-0(\s|$)/);
    expect(document.getElementById('main')!.className).not.toMatch(/(^|\s)flex-1(\s|$)/);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(installCardSpace()).toBe('');
  });

  it('iPhone: the sign-in page shows the Add to Home Screen steps', async () => {
    stubDevice(PHONES.iphone);
    renderApp('/login', { persona: 'signed_out' });
    await signInHeading();
    await passTime(INSTALL_SHEET_DELAY_MS);
    const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
    expect(installText(sheet)[0]).toBe('Tap Share, then Add to Home Screen.');
  });

  it('iPhone: "Install the app" in the sign-in footer opens the steps at once', async () => {
    stubDevice(PHONES.iphone);
    renderApp('/login', { persona: 'signed_out' });
    await signInHeading();
    fireEvent.click(screen.getByRole('button', { name: 'Install the app' }));
    expect(await screen.findByRole('dialog', { name: INSTALL_TITLE })).toBeInTheDocument();
  });

  /*
   * Review of #354 (student-9): asked for from the footer, the card opened at the bottom of the
   * screen while focus stayed on the button under it, and nothing was read out: a VoiceOver user
   * had to swipe past the end of the page to find the steps.
   */
  it('iPhone: "Install the app" moves focus into the card it opens, and Close puts it back', async () => {
    stubDevice(PHONES.iphone);
    renderApp('/login', { persona: 'signed_out' });
    await signInHeading();
    const button = screen.getByRole('button', { name: 'Install the app' });
    button.focus();
    fireEvent.click(button);
    const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
    // The card itself: read out by its name and its steps (its description).
    await vi.waitFor(() => expect(sheet).toHaveFocus());
    expect(sheet).toHaveAccessibleDescription(/^Tap Share, then Add to Home Screen\./);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: INSTALL_TITLE })).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it('iPhone: Escape closes the card it opened and puts focus back on "Install the app"', async () => {
    stubDevice(PHONES.iphone);
    renderApp('/login', { persona: 'signed_out' });
    await signInHeading();
    const button = screen.getByRole('button', { name: 'Install the app' });
    button.focus();
    fireEvent.click(button);
    const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
    await vi.waitFor(() => expect(sheet).toHaveFocus());
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: INSTALL_TITLE })).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  /*
   * Round 5 (student-r4-3): Safari on an iPhone does not focus a tapped button, so focus came into
   * the card from <body> and closing it sent focus to the sign-in heading (scrolling up to it), not
   * back to "Install the app". These tap without focusing the button first.
   */
  it.each([
    [
      'Close',
      (sheet: HTMLElement) => fireEvent.click(within(sheet).getByRole('button', { name: 'Close' })),
    ],
    ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
  ])(
    'iPhone, tapped (focus on <body>): %s puts focus back on "Install the app", without scrolling (round 5)',
    async (_, close) => {
      stubDevice(PHONES.iphone);
      renderApp('/login', { persona: 'signed_out' });
      await signInHeading();
      const button = screen.getByRole('button', { name: 'Install the app' });
      expect(document.activeElement).toBe(document.body);
      const focusCalls = vi.spyOn(button, 'focus');
      fireEvent.click(button);
      const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
      await vi.waitFor(() => expect(sheet).toHaveFocus());
      focusCalls.mockClear();
      close(sheet);
      expect(screen.queryByRole('dialog', { name: INSTALL_TITLE })).not.toBeInTheDocument();
      expect(button).toHaveFocus();
      expect(focusCalls).toHaveBeenCalledWith({ preventScroll: true });
    },
  );

  it('iPhone, the card already up by itself, then tapped (focus on <body>): Close puts focus back on the button (round 5)', async () => {
    stubDevice(PHONES.iphone);
    renderApp('/login', { persona: 'signed_out' });
    await signInHeading();
    await passTime(INSTALL_SHEET_DELAY_MS);
    const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
    const button = screen.getByRole('button', { name: 'Install the app' });
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(button);
    await vi.waitFor(() => expect(sheet).toHaveFocus());
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: INSTALL_TITLE })).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it('iPhone: the card already up by itself takes focus once "Install the app" is pressed', async () => {
    stubDevice(PHONES.iphone);
    renderApp('/login', { persona: 'signed_out' });
    await signInHeading();
    await passTime(INSTALL_SHEET_DELAY_MS);
    const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
    // Up by itself: it takes no focus.
    expect(sheet).not.toHaveFocus();
    const button = screen.getByRole('button', { name: 'Install the app' });
    button.focus();
    fireEvent.click(button);
    await vi.waitFor(() => expect(sheet).toHaveFocus());
    // Pressed again (focus moved back to the footer meanwhile): into the card again.
    button.focus();
    fireEvent.click(button);
    await vi.waitFor(() => expect(sheet).toHaveFocus());
  });

  /*
   * LB-1 (live cross-browser run, 25 Dec 2026): an iPhone 15 Pro held sideways (734 x 343). jsdom
   * has no layout, so the boxes measured on the live site are set by hand: the sign-in action (the
   * box around whatever the page shows for it, not the page around it) at y 258-310, the card
   * 94px tall across the middle. Nothing here names the mark the page uses: the real sign-in page
   * and the real popup have to agree on it.
   */
  it('iPhone on its side: no card by itself over the sign-in button; "Install the app" still opens it', async () => {
    stubDevice(PHONES.iphone);
    // The card's code up front, so "not there" below is not just "not loaded yet".
    await import('./InstallSheetPanel');
    const realInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 343 });
    try {
      const { container } = renderApp('/login', { persona: 'signed_out' });
      const heading = await signInHeading();
      const action = within(container).getByText(
        /Sign-in isn.t available|Continue with Google|Loading Google sign-in/,
      );
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.hasAttribute('data-install-card') ? 94 : 0;
      });
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element,
      ) {
        if (this.hasAttribute('data-install-card')) return new DOMRect(159, 249, 416, 94);
        if (this.contains(action) && !this.contains(heading)) return new DOMRect(157, 258, 420, 52);
        return new DOMRect();
      });
      await passTime(INSTALL_SHEET_DELAY_MS * 2);
      expect(installSheet()).not.toBeInTheDocument();
      expect(installCardSpace()).toBe('');
      fireEvent.click(screen.getByRole('button', { name: 'Install the app' }));
      const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
      await vi.waitFor(() => expect(sheet).toHaveFocus());
      fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
      expect(installSheet()).not.toBeInTheDocument();
    } finally {
      if (realInnerHeight) Object.defineProperty(window, 'innerHeight', realInnerHeight);
    }
  });

  it('appears on the student home (Book a court), above the bottom tabs', async () => {
    stubDevice(PHONES.android);
    renderApp('/book', { persona: 'student_approved' });
    await screen.findByRole('heading', { name: 'Book a court' }, { timeout: 15_000 });
    fireInstallEvent();
    await passTime(INSTALL_SHEET_DELAY_MS);
    const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
    // Lifted by --toast-offset, which index.css sets while the bottom tabs are on the page.
    expect(document.querySelector('[data-bottom-tabs]')).not.toBeNull();
    expect(sheet.className).toMatch(/var\(--toast-offset,0px\)/);
  });

  it('appears once on the staff home after sign-in (staff are users too)', async () => {
    stubDevice(PHONES.android);
    const { router } = renderApp('/admin', { persona: 'admin' });
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/admin'), {
      timeout: 15_000,
    });
    await screen.findByRole('heading', { level: 1 }, { timeout: 15_000 });
    fireInstallEvent();
    await passTime(INSTALL_SHEET_DELAY_MS);
    expect(await screen.findByRole('dialog', { name: INSTALL_TITLE })).toBeInTheDocument();
  });

  it('student home: once per browser session, not again after going to My bookings and back', async () => {
    stubDevice(PHONES.android);
    const { user, router } = renderApp('/book', { persona: 'student_approved' });
    await screen.findByRole('heading', { name: 'Book a court' }, { timeout: 15_000 });
    fireInstallEvent();
    await passTime(INSTALL_SHEET_DELAY_MS);
    const sheet = await screen.findByRole('dialog', { name: INSTALL_TITLE });
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    await act(() => router.navigate('/my-bookings'));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/my-bookings'));
    await act(() => router.navigate('/book'));
    await screen.findByRole('heading', { name: 'Book a court' }, { timeout: 15_000 });
    await passTime(INSTALL_SHEET_DELAY_MS * 3);
    expect(installSheet()).not.toBeInTheDocument();
  });

  it('the installed app (opened from the home screen) never shows it, even at home', async () => {
    stubDevice({ ...PHONES.android, displayMode: 'standalone' });
    renderApp('/book', { persona: 'student_approved' });
    await screen.findByRole('heading', { name: 'Book a court' }, { timeout: 15_000 });
    await passTime(INSTALL_SHEET_DELAY_MS * 3);
    expect(installSheet()).not.toBeInTheDocument();
  });

  it.each<[PersonaId, string]>([
    ['admin', '/admin/verifications'],
    ['super_admin', '/admin/settings'],
  ])('never appears on other staff pages (%s at %s)', async (persona, path) => {
    stubDevice(PHONES.android);
    const { router } = renderApp(path, { persona });
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(path), { timeout: 15_000 });
    await screen.findByRole('heading', { level: 1 }, { timeout: 15_000 });
    fireInstallEvent();
    await passTime(INSTALL_SHEET_DELAY_MS * 3);
    expect(installSheet()).not.toBeInTheDocument();
  });

  it('waits for the "new version" toast, as the app shell mounts both', async () => {
    stubDevice(PHONES.android);
    setPersonaId('signed_out');
    ensureMockCsrfCookie();
    const updater = fakeUpdater(true);
    // As App.tsx: the router, then the update notifier, inside one ToastProvider.
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <ToastProvider>
          <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/login'] })} />
          <UpdateNotifier updater={updater} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await signInHeading();
    fireInstallEvent();
    await passTime(INSTALL_SHEET_DELAY_MS * 2);
    expect(screen.getByText('A new version of the app is ready.')).toBeInTheDocument();
    expect(installSheet()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    expect(await screen.findByRole('dialog', { name: INSTALL_TITLE })).toBeInTheDocument();
  });

  it('steps aside while the booking sheet is open on Book a court', async () => {
    stubDevice(PHONES.android);
    const { user } = renderApp('/book', { persona: 'student_approved' });
    await screen.findByRole('heading', { name: 'Book a court' }, { timeout: 15_000 });
    fireInstallEvent();
    await passTime(INSTALL_SHEET_DELAY_MS);
    await screen.findByRole('dialog', { name: INSTALL_TITLE });
    // A free hour opens the confirm sheet (a modal): the popup gets out of its way.
    await user.click(await findSlotCell(freeCell('4:00 PM', 'Court 1')));
    await screen.findByRole('dialog', { name: 'Book this court?' });
    expect(installSheet()).not.toBeInTheDocument();
    await act(async () => {
      await user.keyboard('{Escape}');
    });
    expect(await screen.findByRole('dialog', { name: INSTALL_TITLE })).toBeInTheDocument();
  });
});
