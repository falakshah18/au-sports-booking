import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';
import { shortcutUndo } from './verificationModel';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';

autoLoadIdPhotos();

/*
 * F-03 (cross-browser QA, 25 Dec 2026): A says "Approving … (5 seconds to undo)". Reloading or
 * closing the tab inside those 5 s lost the approval: the wait was a window timer and the panel
 * sent it only when React unmounted it, which a reload never does. Now the page going away
 * (`pagehide`) sends the waiting approval at once, with `keepalive` so the browser finishes it
 * after the page has gone (with the session cookie and the CSRF header, like any other request).
 * Undo still cancels it, and it is never sent twice.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(async () => {
  // An approval still waiting is sent as the panel unmounts: let it land before the next test
  // resets the mock database, or it approves that test's Riya.
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 100));
  server.resetHandlers();
  server.events.removeAllListeners();
  shortcutUndo.ms = 5000;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function desktop() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

interface Sent {
  path: string;
  csrf: string | null;
  body: Record<string, unknown>;
}

const csrfCookie = () => /(?:^|; )csrf_token=([^;]*)/.exec(document.cookie)?.[1] ?? null;

function trackStatusPatches() {
  const sent: Sent[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (request.method !== 'PATCH' || !url.pathname.endsWith('/status')) return;
    const entry: Sent = {
      path: url.pathname,
      csrf: request.headers.get('X-CSRF-Token'),
      body: {},
    };
    sent.push(entry);
    void request
      .clone()
      .json()
      .then((body: Record<string, unknown>) => {
        entry.body = body;
      });
  });
  return sent;
}

async function pressA() {
  desktop();
  const app = renderApp('/admin/verifications', { persona: 'admin' });
  const heading = await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
  act(() => heading.focus());
  await app.user.keyboard('a');
  expect(await screen.findByText('Approving Riya…')).toBeVisible();
  return app;
}

const pageHide = (persisted = false) =>
  act(() => {
    const event = new Event('pagehide');
    Object.defineProperty(event, 'persisted', { value: persisted });
    window.dispatchEvent(event);
  });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('F-03 an A approval waiting when the page goes away', () => {
  it('is sent at once, with keepalive, the CSRF header and the cookie, as it stands', async () => {
    shortcutUndo.ms = 60_000;
    const sent = trackStatusPatches();
    await pressA();
    expect(sent).toHaveLength(0);
    // The photos the approver looked at (an approval may clear them in the mock afterwards).
    const photosSent = findUser('u-riya')!.id_card_uploaded_at;
    expect(photosSent).toBeTruthy();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    pageHide();
    // Started inside the pagehide handler itself (nothing waits for a later task or microtask).
    const started = fetchSpy.mock.calls.filter(
      ([url]) => typeof url === 'string' && url.endsWith('/status'),
    );
    expect(started).toHaveLength(1);
    // What the browser is asked to send (MSW's copy of the request drops keepalive and
    // credentials, so they are read from the call itself): keepalive, the session cookie
    // (credentials: include) and the CSRF header from the csrf_token cookie.
    const init = started[0][1]!;
    expect(init).toMatchObject({ method: 'PATCH', keepalive: true, credentials: 'include' });
    expect(new Headers(init.headers).get('X-CSRF-Token')).toBe(csrfCookie());
    fetchSpy.mockRestore();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].path).toBe('/api/v1/admin/users/u-riya/status');
    expect(sent[0].csrf).toBe(csrfCookie());
    await waitFor(() =>
      expect(sent[0].body).toMatchObject({ status: 'APPROVED', expected_status: 'PENDING' }),
    );
    // The same instant (the list says it in IST, the mock database in UTC).
    expect(Date.parse(sent[0].body.expected_id_card_uploaded_at as string)).toBe(
      Date.parse(photosSent!),
    );
    await waitFor(() => expect(findUser('u-riya')!.verification_status).toBe('APPROVED'));
    // The waiting toast is gone: it was sent, not waiting any more.
    expect(screen.queryByText('Approving Riya…')).toBeNull();
  });

  it('after Undo, nothing is sent', async () => {
    shortcutUndo.ms = 60_000;
    const sent = trackStatusPatches();
    const { user } = await pressA();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await screen.findByText('Not approved. Riya is still waiting.');
    pageHide();
    await wait(50);
    expect(sent).toHaveLength(0);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });

  it('is sent once: not again by a second pagehide, the end of the wait or the panel closing', async () => {
    shortcutUndo.ms = 300;
    const sent = trackStatusPatches();
    const { unmount } = await pressA();
    pageHide();
    pageHide(true);
    await wait(450);
    unmount();
    await wait(50);
    expect(sent).toHaveLength(1);
  });

  it('a page kept for Back (persisted) is sent too, and coming back shows it approved', async () => {
    shortcutUndo.ms = 60_000;
    const sent = trackStatusPatches();
    await pressA();
    pageHide(true);
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeVisible();
    expect(sent).toHaveLength(1);
  });

  it('a send that fails (page kept for Back) says so once and leaves the student waiting', async () => {
    shortcutUndo.ms = 60_000;
    server.use(
      http.patch(api('/admin/users/:id/status'), () =>
        HttpResponse.json({ error_code: 'SERVER_ERROR', message: 'x' }, { status: 500 }),
      ),
    );
    const sent = trackStatusPatches();
    await pressA();
    pageHide(true);
    expect(
      await screen.findByText('Something went wrong on our side. Please try again.'),
    ).toBeVisible();
    await wait(100);
    expect(sent).toHaveLength(1);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
    expect(screen.getByRole('heading', { level: 2, name: 'Riya Shah' })).toBeInTheDocument();
  });

  it('with no approval waiting, the page going away sends nothing', async () => {
    shortcutUndo.ms = 60_000;
    desktop();
    const sent = trackStatusPatches();
    renderApp('/admin/verifications', { persona: 'admin' });
    await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
    pageHide();
    await wait(50);
    expect(sent).toHaveLength(0);
  });

  it('an end date edited to one the server refuses during the wait is not sent', async () => {
    shortcutUndo.ms = 60_000;
    const sent = trackStatusPatches();
    const { user } = await pressA();
    await user.click(screen.getByRole('button', { name: 'Change' }));
    const field = await screen.findByLabelText('Access lasts until');
    fireEvent.change(field, { target: { value: '2001-01-01' } });
    pageHide();
    await wait(50);
    expect(sent).toHaveLength(0);
  });

  it('shows a danger toast when an A-shortcut flush returns VERIFICATION_EXPIRY_REQUIRED', async () => {
    shortcutUndo.ms = 60_000;
    server.use(
      http.patch(api('/admin/users/:id/status'), () =>
        HttpResponse.json(
          {
            error_code: 'VERIFICATION_EXPIRY_REQUIRED',
            message: 'Pick an end date between today and 60 months from now.',
            request_id: 'r-exp',
          },
          { status: 400 },
        ),
      ),
    );
    await pressA();
    // Flush via pagehide (moveOn: false) — state updates cannot show inline once leaving/unmounted.
    pageHide();
    expect(
      await screen.findByText('Pick an expiry date from today to 5 years ahead.'),
    ).toBeVisible();
  });
});
